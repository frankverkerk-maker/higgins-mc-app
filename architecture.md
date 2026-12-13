# Bestaande Higgins Command Center-architectuur

Projectroot: `/home/ubuntu/higgins-mc-app`. Bestaande mobiele Expo SDK54-/React Native0.81-/React19-app met Expo Router, NativeWind4 en TypeScript. De webexport en native app delen bestaande schermen. Express/tRPC11 en SuperJSON vormen de bestaande appserver; Drizzle/MySQL is de beheerde gedeelde gegevenslaag. Wijzigingen aan SDK, backendarchitectuur of schema vallen niet onder het herstel van webfunctionaliteit.

De bestaande donkere, compacte communication-first-interface blijft leidend. Gebruik dezelfde kleuren, componenten en touchzones. Native en web hebben afzonderlijke bestand-/dialoogadapters nodig; een Chromiumtest is geen fysieke iPhonecertificering.

## Backend- en sessiegrens

De bestaande MC-origin is `https://higgins-dash-bbdpujw2.manus.space`. Chat en taakstatus gebruiken de bestaande `higgins.chat`- en `higgins.getTaskStatus`-routes rechtstreeks. Overige bestaande `higgins.*`-functies gebruiken de bestaande Command Center-proxy. Er komt geen derde engine- of issuerroute. Niet-idempotente mutaties worden niet automatisch herhaald; uitval activeert geen lokale tweede engine.

De gewone appaccountsession en de geverifieerde MC-devicesessie blijven gescheiden. Bestaande MC REST-routes onder `/api/device` verzorgen passkey/session-uitgifte en refresh. De enige MC-coördinatietaak bevestigt op 13 december 14:37–14:38 het werkelijke gepubliceerde returncontract, servergeverifieerde ownermetadata en persistente eigenaar-only toegang. Een oudere response zonder ownerId levert geen lokale auth-PASS. De bestaande passkey-RP/origin is het geautoriseerde GitHub Pages-adres. Voeg geen ongedocumenteerd parallel bridgeprotocol toe.

De bestaande tRPC-client verdeelt operaties met `splitLink` over drie onafhankelijke `httpBatchLink`-instanties: CC-account/API, uitsluitend publieke MC-queries (`getBuilding`, `getAgentStatus`, `dailyBriefing`) en persoonlijke MC-queries/mutations. Een ontbrekende of hangende MC-sessie kan de publieke/CC-batches niet blokkeren. Alleen de persoonlijke link leest de centrale MC-sessiemanager en voegt exact `x-higgins-device-session` toe. Lokale sessiefouten hebben een herkenbare tRPC-aanmeldvorm; de interface verwijst naar de bestaande Settings-koppelkaart.

`OwnerQueryBoundary` vervangt bij de lokale Auth-/MC-sessie-epoch de QueryClient, persoonlijke observers, mutationstate, ChatUnreadProvider en bestaande navigatieschermen. Alleen cachewissen is onvoldoende voor een reeds gemonteerde observer. De gebonden tRPC-client fencet oude persoonlijke verzendingen vóór en na asynchrone headeropbouw. Er gaat geen lokale ownerclaim of epoch naar MC. Een installatie publiceert haar lokale epoch pas na de geverifieerde opslagcommit en invalideert niet haar eigen Auth-returnticket.

Het minimale lokale approvaljournal bewaart uitsluitend approvalId, action en toestand per MC-owner. De volledige claim staat vóór de eerste mutation op dezelfde stabiele adapterqueue; sending wordt na herstart unknown en blijft gesloten. De tombstones blijven bij unlink behouden, zonder kaartinhoud of credentials. De echte MC-queue blijft verantwoordelijk voor objectautorisatie, verwerking en eventuele serverreceipts.

De actuele MC `higgins.dailyBriefing` vereist een inputobject en accepteert optioneel een locatiestring. Het antwoord bevat `quote.text`/`author` en expliciete null voor niet aangesloten weer-/nieuwsbronnen. De client normaliseert nullnieuwsvelden voor veilige rendering, toont ontbrekende bronnen afzonderlijk en houdt de quotekaart zichtbaar bij fouten. Hij start nooit de afzonderlijke uitgebreide MC-generator of een lokale engine als readfallback. Persoonlijke briefing en goedkeuringen blijven in CC beveiligd, ook waar een MC-rollout observe/off zou toestaan.

## Uitvoering en bronbeheer

De bestaande twee beheerde ontwikkelprocessen zijn `api` op3000 en `metro` op8081. Geen nieuwe listeners of aparte scaffold. Canonieke Manus-main levert checkpoints; de bestaande GitHubbranch `manus/fase-43-validated-proxy` is de samenwerkingskopie. GitHub-main heeft een onafhankelijke geschiedenis en blijft ongemoeid.

Installatie gebruikt uitsluitend `pnpm@9.12.0` met de canonieke `pnpm-lock.yaml`; de verouderde tweede npm-lock is verwijderd. De twee Expo-modules volgen de bestaande SDK54-matrix. De expliciete releasefingerprint bevat ook de testbepalende installatiehandleiding en een afwezigheidsmarker voor de oude npm-lock.

De bestaande Toweractie geeft uitsluitend een lokaal chatconcept mee. Chat consumeert de routeparameter eenmalig, ook zonder MC-koppeling, zodat een nieuwe owner-bound schermmount het oude concept niet herintroduceert. De persoonlijke opdracht-/mediahandlers blijven de echte MC-owner, epoch en scopes vereisen.

## Validatie

Gerichte regressies gebruiken echte handlers/schema's en geïsoleerde externe grenzen. De standaard Vitest-run is begrensd en hermetisch. Web- en serverbuild, TypeScript, route-/touchcontrole en daadwerkelijke publicatieversie worden afzonderlijk vastgelegd. Tests schrijven nooit naar de gedeelde productie-DB en starten geen echte providers, notificaties of financiële acties.

## Gedeelde MC-return v1 — 13 december

Het definitieve MC-contract gebruikt uitsluitend de bestaande MC-engine met `/api/device/return/{begin,authorize,rp/options,rp/verify,exchange}`. De huidige CC-webclient is `higgins-command-center-web` met vaste returnlocatie `https://higginsmc-fzaggof9.manus.space/settings`. De bestaande GitHub-RP (`frankverkerk-maker.github.io`, bestaande `gh-pages`-settings) krijgt alleen een additive returnmodus. Geen app, passkeys of onafhankelijke GitHub-main wordt vervangen.

CC bewaart een cryptografische state/PKCE-verifier uitsluitend in de actieve lokale transactie, reserveert het echte autorisatievenster tijdens de drukactie en accepteert alleen MC-origin én de exacte Window-referentie. Geheime grants/codes/bundles staan nooit in URL's, logs of displaycache. Eén uitwisseling wordt vóór await geclaimd en nooit automatisch herhaald. COOP-/popupverlies faalt gesloten; het leidt niet tot lossere sourcechecks of polling zonder code.

De centrale MC-sessiemanager schrijft één volledig door echte MC-status gevalideerd record op de bestaande device-key, met server-owner/device/scopes/expiry, access en refresh. Alle writes/purges delen dezelfde opslagqueue en generatie/revisiefences. Refresh is single-flight en houdt de absolute eindtijd; onzekerheid leidt niet tot een tweede refresh. Logout blokkeert onmiddellijk, capturet de oude opslagowner vóór het wissen en laat late callbacks niets herinstalleren. De afzonderlijke CC-account/displaycache wordt niet als MC-owner gebruikt of blind met een MC-ID vergeleken.

De nieuwe automatische return is webgebonden; native secure storage wordt wel door dezelfde manager beheerd maar native browserreturn, persoonlijke biometrie en fysieke iPhoneacceptatie zijn geen bewezen webtestresultaat. De issuer-/helper-/CC-publicatie en persoonlijke WebAuthn blijven afzonderlijke acceptatiepoorten.

# Higgins Command Center — productregels

## Bestaande app behouden

Onderhoud de bestaande Expo/React Native/Express/tRPC-app. Geen nieuwe app, scaffold, aparte backend of directe losse agentchat. Higgins is de ingang voor opdrachten. Nathalie is Office Manager; Elena Vasquez blijft de afzonderlijke JLC-agent. Behoud bestaande Board-, Finance-, security-, document-, audio- en Towerfuncties. De Tower heeft acht openbare niveaus en drie interne basements. Ondersteun Nederlands, Duits en Engels en kleine iPhoneschermen.

## Persoonlijke opdrachten en privacy

Een lokale naam of gewone Command Center-accountsession is geen MC-devicesessie. Alleen een door de bestaande MC-passkeyketen uitgegeven sessie mag als `x-higgins-device-session` naar de vaste MC-origin worden verstuurd. De MC-server bepaalt eigenaar en scopes. Geen gefabriceerde JWT, ownerclaim, adminfallback of providercredential. Werk de echte aanmelding af via het bestaande account-/passkeypad; vereiste persoonlijke bevestiging blijft bij Frank.

Bewaar geschiedenis, concepten, documenten en outbox per eigenaar. Bij eigenaarwissel mag oude inhoud of een laat asynchroon resultaat niet bij de nieuwe eigenaar terechtkomen. Bestaande globale gegevens uitsluitend expliciet lokaal overnemen. Lokaal uitloggen beëindigt de lokale toegang, maar mag geen onbewezen serverrevocatie of externe taakstop claimen.

Een succesvolle geverifieerde MC-installatie en lokale unlink vervangen de persoonlijke queryobservers en bestaande schermstate via een lokale sessie-epoch. Die epoch is geen identiteit en gaat niet naar MC. Onzekere refreshcredentials en approvalpogingen moeten vóór de eerste POST duurzaam worden geclaimd. Een herstart maakt geen nieuwe verzendmogelijkheid; bewaar minimale approvaltombstones ook na lokale unlink.

## Veilige uitvoering en eerlijke status

Bewaar requestId vóór verzending. Bekende taskId wordt uitsluitend via de bestaande statusroute gelezen. Een onzekere gewone POST wordt niet herhaald. Geen automatische mutationretries of lokale tweede-enginefallback. De interface onderscheidt ontvangen, verwerking, voltooid, mislukt en onbekende ontvangst. Een fout of timeout is nooit een geslaagde goedkeuring. Gebruik geen bedienbare demobesluiten als echte acties.

Publieke daggegevens en de agentdirectory mogen niet uitvallen door een ontbrekende persoonlijke MC-apparaatsessie in een gedeelde transportbatch. Persoonlijke briefing, taken, goedkeuringen en alle mutations blijven afzonderlijk beveiligd. Echte lokale sessiefouten moeten als aanmeldfout herkenbaar zijn en naar de bestaande koppelkaart leiden.

Lees de dagquote uit het actuele MC-contract, inclusief expliciet nullable nieuwsvelden. Houd de quotekaart zichtbaar bij laadfout of lege data. Geef ontbrekende weer-/nieuwsbronnen aan als niet beschikbaar; vervang ze niet door voorbeelden en start geen uitgebreide generator als stille readfallback. Cloudbereikbaarheid bevestigt geen persoonlijke gegevens, opdrachten of aangesloten weerbron.

Gebruik alleen gevalideerde HTTPS-documentreferenties met bewezen bron voor downloads. Een onbewezen legacy-relatief blijft metadata. Onderteken geen willekeurige storagekeys voor anonieme gebruikers. Een lokale naamopslagfout mag de bestaande navigatie niet verbergen. Bestaande controls blijven gelokaliseerd, toegankelijk, minimaal 44px waar bedienbaar en respecteren de systeemvoorkeur voor verminderde beweging.

Een expliciete Toweractie mag ook zonder MC-koppeling uitsluitend het lokale Higgins-chatconcept invullen. Consumeer die routeparameter eenmalig en wis het concept bij eigenaarwissel. Verzenden, uploads en andere persoonlijke acties blijven volledig geverifieerd. Gebruik uitsluitend de vastgelegde pnpm-versie en canonieke pnpm-lock voor reproduceerbare installatie; geen afwijkende tweede npm-lock.

## Integratieacceptatie van 12 december 2026

Controleer alle bestaande hoofdschermen en de bestaande GitHub-samenwerkingsbranch. Test echte applicatielogica en handlers; isoleer uitsluitend externe providers, opslag/DB en devices waar effecten ontstaan. De standaardtestsuite mag geen echte provideracties, gedeelde DBwrites, push of financiële acties veroorzaken. Live webbereikbaarheid, browseremulatie, gesimuleerde integratie en echte persoonlijke/native acceptatie worden afzonderlijk gerapporteerd.

Frank wil alle technische configuratie door ons laten uitvoeren. De eerdere beperking op GitHub/checkpoints/publicatie is op 12 december expliciet vervangen door toestemming om geteste verbeteringen naar de bestaande GitHubbranch en bestaande publicatie te brengen. Geen force-push, nieuwe repository of overschrijven van de onafhankelijke GitHub-main.

# Higgins Command Center — productregels

## Bestaande app behouden

Onderhoud de bestaande Expo/React Native/Express/tRPC-app. Geen nieuwe app, scaffold, aparte backend of directe losse agentchat. Higgins is de ingang voor opdrachten. Nathalie is Office Manager; Elena Vasquez blijft de afzonderlijke JLC-agent. Behoud bestaande Board-, Finance-, security-, document-, audio- en Towerfuncties. De Tower heeft acht openbare niveaus en drie interne basements. Ondersteun Nederlands, Duits en Engels en kleine iPhoneschermen.

## Persoonlijke opdrachten en privacy

Een lokale naam of gewone Command Center-accountsession is geen MC-devicesessie. Alleen een door de bestaande MC-passkeyketen uitgegeven sessie mag als `x-higgins-device-session` naar de vaste MC-origin worden verstuurd. De MC-server bepaalt eigenaar en scopes. Geen gefabriceerde JWT, ownerclaim, adminfallback of providercredential. Werk de echte aanmelding af via het bestaande account-/passkeypad; vereiste persoonlijke bevestiging blijft bij Frank.

Bewaar geschiedenis, concepten, documenten en outbox per eigenaar. Bij eigenaarwissel mag oude inhoud of een laat asynchroon resultaat niet bij de nieuwe eigenaar terechtkomen. Bestaande globale gegevens uitsluitend expliciet lokaal overnemen. Lokaal uitloggen beëindigt de lokale toegang, maar mag geen onbewezen serverrevocatie of externe taakstop claimen.

## Veilige uitvoering en eerlijke status

Bewaar requestId vóór verzending. Bekende taskId wordt uitsluitend via de bestaande statusroute gelezen. Een onzekere gewone POST wordt niet herhaald. Geen automatische mutationretries of lokale tweede-enginefallback. De interface onderscheidt ontvangen, verwerking, voltooid, mislukt en onbekende ontvangst. Een fout of timeout is nooit een geslaagde goedkeuring. Gebruik geen bedienbare demobesluiten als echte acties.

## Integratieacceptatie van 12 december 2026

Controleer alle bestaande hoofdschermen en de bestaande GitHub-samenwerkingsbranch. Test echte applicatielogica en handlers; isoleer uitsluitend externe providers, opslag/DB en devices waar effecten ontstaan. De standaardtestsuite mag geen echte provideracties, gedeelde DBwrites, push of financiële acties veroorzaken. Live webbereikbaarheid, browseremulatie, gesimuleerde integratie en echte persoonlijke/native acceptatie worden afzonderlijk gerapporteerd.

Frank wil alle technische configuratie door ons laten uitvoeren. De eerdere beperking op GitHub/checkpoints/publicatie is op 12 december expliciet vervangen door toestemming om geteste verbeteringen naar de bestaande GitHubbranch en bestaande publicatie te brengen. Geen force-push, nieuwe repository of overschrijven van de onafhankelijke GitHub-main.

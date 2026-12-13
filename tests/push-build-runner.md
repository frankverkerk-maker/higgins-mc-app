# Bestaande hermetische CC-test-runner

De canonieke package manager is `pnpm@9.12.0` met `pnpm-lock.yaml`. De twee native modules zijn uitsluitend teruggebracht naar de bestaande Expo SDK54-matrix: `expo-device ~8.0.10` en `expo-document-picker ~14.0.8`. Dit is geen SDK-upgrade. Er worden tijdens regressies geen packages of native binaries geïnstalleerd.

De daadwerkelijk aanwezige browserfixtureomgeving is vastgelegd in `helpers/browser-runner-versions.json`: Python 3.12.3, Python Playwright 1.65.3 en Chromium 156.0.8078.129 op `/usr/bin/chromium`, met Node 22.23.4 en pnpm 9.12.0. De Python-dependency staat exact in `helpers/browser-runner-requirements.txt`; dit bestand is een declaratie, geen automatisch installatiecommando. Een schone runner moet deze omgeving vooraf beschikbaar stellen.

Controleer effectvrij met `python3 tests/helpers/browser-runner-prerequisites.py` of `pnpm test:prerequisites`. De check leest alleen pakketmetadata en `chromium --version`; geen browser wordt gestart of gedownload. Afwezigheid of versieafwijking geeft exit 1 met een concrete foutmelding. Tests worden niet stil overgeslagen. De bestaande browserhelpers en hun requestfixtures blijven ongewijzigd. De releaseverificatie controleert prerequisites vóór haar twee parent-owned fullsuite-runs.

Gebruik `vitest.config.ts` voor gerichte regressies. Beide alternatieve configs erven dezelfde env-disable, DENY-setup en één worker via `mergeConfig`; hun include-selecties zijn expliciet vervangen omdat configmerge arrays anders combineert. De DENY-setup bewaakt JavaScript-externals, niet subprocess- of OS-netwerk. Browserfixtures behouden daarom hun eigen externe blokkades.

`bash scripts/verify-integration-release.sh --source-hash` leest uitsluitend de expliciete niet-geheime buildinputs en schrijft geen outputbestanden; het voert geen suites of builds uit. De gewone releaseworkflow blijft bij de parent na de bronfreeze.

De npm-lockfile blijft behouden. Hij was al niet synchroon en is niet de ondersteunde canonical-pnpm-installatie. Eventuele npm-synchronisatie is een aparte beslissing, geen reden tot blind verwijderen of brede dependencyresolutie.

Een groene offline pushfixture is geen echte pushbezorging, native SDK-ABI-acceptatie of fysieke iPhone-PASS. Ook bestaat geen vulnerability-free claim: de eerdere registry-audit eindigde met exit 137 zonder bruikbare bytes. De kwetsbaarheidsaantallen blijven onbekend.

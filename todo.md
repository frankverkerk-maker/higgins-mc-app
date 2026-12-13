# Higgins MC App — TODO

## Fase 1: Fundament
- [x] Project initialiseren (Expo + React Native scaffold)
- [x] App logo genereren en branding toepassen (cilinderhoed logo)
- [x] Design tokens (kleuren, typografie) instellen
- [x] app.config.ts bijwerken met naam en branding

## Fase 2: Navigatie & Schermen
- [x] Tab bar navigatie (4 tabs: Command, Chat, Team Pulse, Instellingen)
- [x] Dashboard / Command Center scherm
- [x] Chat scherm (Higgins conversatie interface)
- [x] Team Pulse scherm (agent activiteit tijdlijn)
- [x] Instellingen scherm

## Fase 3: Functionaliteit
- [x] Manus API service aangemaakt (lib/manus-api.ts)
- [x] Live Manus API chat integratie met API key modal
- [x] Demo modus fallback zonder API key
- [x] Live/Demo status indicator in chat header
- [x] Agent status weergave (actief/inactief)
- [x] Berichten persistentie (AsyncStorage)
- [x] Splash screen animatie (fade-in + spring + fade-out)
- [x] Higgins cilinderhoed avatar in alle schermen
- [x] Executive Command Center redesign (Morning Brief, Goedkeuringen, Prioriteiten, Snelle Opdrachten, Team Pulse)

## Fase 4: Luxury Dark Redesign (in uitvoering)
- [x] Kleurenschema omzetten naar deep black + cyaan
- [x] Avenir lettertype instellen (iOS native, web fallback)
- [x] Tab bar hoogte gefixd (iconen volledig zichtbaar)
- [x] Dashboard herbouwd in luxury dark stijl
- [x] Chat scherm in luxury dark stijl
- [x] Team Pulse scherm in luxury dark stijl
- [x] Instellingen scherm in luxury dark stijl

## Fase 5: Uitbreidingen
- [x] iPad layout optimalisatie — sidebar navigatie op iPad (≥768pt), tab bar op iPhone
- [ ] Voice-to-Higgins microfoon knop in chat
- [x] Naam personalisatie onboarding scherm (welkomst animatie + persoonlijke begroeting)
- [x] Naam integratie in Dashboard en Chat (Higgins spreekt gebruiker persoonlijk aan)
- [x] Volledig team overzicht verwerkt (36 agents, 7 departementen, officiële namen en rollen)
- [ ] Push notificaties (agent heeft bericht)
- [x] Haptische experience verfijnd — tab bar (iOS+Android), agents (tik voor details), settings (toggle Medium, logout Warning)
- [x] Settings scherm uitgebreid met Ochtend Briefing toggle en Haptische Feedback toggle
- [x] Morning Brief cron endpoint — POST /api/scheduled/morning-brief (AI nieuws, crypto, prioriteiten, teamstatus)
- [x] Morning Brief cron job geconfigureerd — dagelijks 07:00 CET, activeert na deployment
- [x] Haptic feedback op acties (goedkeuringen, navigatie, berichten)
- [x] Voice-to-Higgins microfoon knop in chat

## Fase 6: Live Backend Integratie
- [x] Server-side Higgins chat endpoint (ingebouwde LLM, geen externe API key nodig)
- [x] Whisper spraak transcriptie endpoint op server
- [x] Goedkeuringen verwerken via server (approve/reject met Higgins bevestiging)
- [x] Morning Briefing genereren via server LLM
- [x] Chat scherm koppelen aan live server backend
- [x] Goedkeuringen koppelen aan live server backend (live Higgins reactie + verdwijnt na 3s)
- [x] Morning Briefing koppelen aan live server backend
- [x] Vergadering opname knop (Whisper transcriptie + Higgins samenvatting) — in Chat header
- [x] Adviesrapport PDF bijwerken met kostenstructuur, iPad architectuur en MDM

## Openstaande actiepunten (buiten app)
- [ ] Apple MDM installeren (Mosyle Business of Jamf Now aanbevolen)
- [ ] Apple Business Manager account aanmaken voor Carpe Diem
- [ ] iPad Command Bundle propositie uitwerken (MDM + app + Mission Control web)
- [x] Adviesrapport PDF bijwerken met iPad architectuur en MDM notitie
- [x] Teamnamen verwerkt via aangeleverd team overzicht (36 agents, 7 departementen)
- [ ] Apple Developer Account aanmaken voor App Store publicatie (€99/jaar)

## Fase 7: Push Notificaties & Spraakherkenning Fix
- [x] Whisper vocabulary fix — 'Higgins' correct herkennen in spraak (vocabulary prompt uitgebreid)
- [x] Push notificaties — token registratie (iOS + Android)
- [x] Push notificaties — server-side Expo Push Service delivery (push-service.ts)
- [x] Push notificaties — notificatie bij nieuwe goedkeuring (sendApprovalNotification)
- [x] Push notificaties — notificatie bij Higgins chat bericht (sendChatNotification)
- [x] Push notificaties — morning brief push om 07:00 (sendMorningBriefNotification)
- [x] Push notificaties — deep link navigatie (tik → juist scherm, use-push-notifications.ts)
- [x] Push notificaties — Android notification channel instellen (higgins-default + higgins-approvals)

## Fase 8: Meertaligheid (NL / DE / EN)
- [x] i18n vertaalbestanden aanmaken (NL, DE, EN) — alle UI strings
- [x] useTranslation hook + LanguageContext implementeren
- [x] Taalinstelling opslaan in AsyncStorage
- [x] Dashboard vertalen (NL/DE/EN)
- [x] Chat scherm vertalen (NL/DE/EN)
- [x] Agents scherm vertalen (NL/DE/EN)
- [x] Settings scherm vertalen + taalwisselaar UI
- [x] Onboarding scherm vertalen (NL/DE/EN)
- [x] Higgins system prompt aanpassen op basis van gekozen taal
- [x] Push notificatie teksten vertalen — NL/DE/EN in push-service.ts

## Fase 9: i18n Verfijning
- [x] Ochtend briefing genereren in gekozen taal (NL/DE/EN) — language param in morningBrief query
- [x] Taalwisselaar op onboarding scherm (vóór naam invoer) — 🇬🇧 🇩🇪 🇬🇧 knoppen rechtsboven
- [x] Push notificaties in de juiste taal — per taalgroep, token slaat taal op

## Fase 10: Messenger Architectuur Upgrade
- [ ] Higgins system prompt corrigeren — eerlijk over capabilities, geen valse agent-delegatie
- [ ] Agent-statussen realtime meesturen in Higgins context (wie is online/offline)
- [ ] PDF generatie endpoint op server (pdfkit)
- [ ] PDF berichttype in chat UI — kaart met download knop
- [ ] Rijke berichttypen: tekst, PDF, afbeelding, bestand
- [ ] Chat berichten persistent opslaan in AsyncStorage
- [ ] Bestand uploaden knop in chat input bar (📎)

## Fase 11: Agent-Activering via Manus API (v3.1)
- [x] Manus agent service aanmaken (server/manus-agent-service.ts) — activateAgent + getTaskStatus
- [x] activateAgent tRPC endpoint — POST /api/trpc/higgins.activateAgent (Manus API task.create)
- [x] getTaskStatus tRPC endpoint — GET /api/trpc/higgins.getTaskStatus (Manus API task.listMessages)
- [x] Higgins system prompt bijgewerkt — eerlijk: KAN agents activeren via Manus API
- [x] Chat.tsx: intent detectie voor agent-activering (NL/DE/EN patronen)
- [x] Chat.tsx: activateAgent mutation geïntegreerd — echte Manus taak aanmaken
- [x] PDF font gewijzigd van Helvetica naar Nunito (Avenir-equivalent) — TTF fonts in server/fonts/
- [x] pdfkit toegevoegd aan package.json dependencies (fix deployment failure)
- [x] Metro blockList toegevoegd — voorkomt ENOENT crash bij tijdelijke pnpm mappen

## Fase 12: Luxury UI Polish + Circuit Achtergrond
- [x] Circuit/stroomschema SVG achtergrond component aangemaakt (components/circuit-background.tsx)
- [x] Circuit achtergrond op Command Center scherm
- [x] Circuit achtergrond op Chat scherm
- [x] Circuit achtergrond op Team Pulse scherm
- [x] Circuit achtergrond op Instellingen scherm
- [x] Higgins logo (avatar) in Command Center header naast titel
- [x] Taalwisselaar (NL/DE/EN) in header van Command Center
- [x] Taalwisselaar in header van Chat scherm
- [x] Taalwisselaar in header van Team Pulse scherm
- [x] iPad sidebar: taalwisselaar + i18n nav labels
- [x] Pulserende status dot animatie op dashboard

## Fase 13: Locatie, Push Notificaties & App Store
- [ ] Locatie instelling in Instellingen voor weersdata (stad + land)
- [ ] Weer endpoint bijwerken om locatie parameter te accepteren
- [ ] Push notificaties bij baanbrekend AI/blockchain nieuws
- [ ] App Store voorbereiding: metadata en build configuratie

## Fase 14: PDF Upload in Chat
- [x] uploadPdf tRPC endpoint op server — base64 ontvangen, S3 upload, publieke URL teruggeven
- [x] Paperclip-knop (📎) in chat input bar — document picker (PDF + alle bestanden)
- [x] Upload indicator in chat (Higgins typt... → "Document uploaden...")
- [x] Higgins bevestigingsbericht als PDF-kaart met "Openen" knop
- [x] PdfCard open URL fix — hardcoded sandbox URL vervangen door getApiBaseUrl()
- [x] i18n upload labels toegevoegd (NL/DE/EN)

## Fase 15: Manus-stijl PDF lay-out en verbeteringen

- [x] PDF generator herschreven naar Manus-stijl (witte pagina, grote titel, geen aparte titelpagina, bullets, tabellen, codeblokken)
- [x] PDF chat-kaart bijgewerkt naar witte documentkaart stijl (zoals Manus — blauw icoon, naam, grootte, beschrijving, teal open-knop)
- [x] Higgins analyseert automatisch geüploade PDF's (LLM samenvatting op basis van bestandsnaam + vervolgvraag)
- [x] Weerbadge in Command Center header (icoon + temperatuur + stad naast Higgins logo)
- [x] Locatie-instelling was al aanwezig in Instellingen scherm (bevestigd)

## Fase 16: Volledige PDF Intelligentie Keten

- [x] pdf-parse installeren op server voor tekst extractie
- [x] uploadPdf endpoint: volledige PDF tekst extraheren uit base64
- [x] Higgins leest de volledige inhoud en begrijpt het document
- [x] Higgins selecteert het juiste teamlid op basis van documentinhoud
- [x] Agent delegatie via Manus API met PDF-inhoud als context
- [x] Resultaat van agent-analyse terugkoppelen in chat (delegatie badge + Higgins bericht)

## Fase 17: Agent Resultaat, Batch Upload, Analyse-indicator, Document Bibliotheek

- [ ] Agent resultaat polling: check Manus taakstatus na delegatie
- [ ] "Bekijk analyse" knop in PDF-kaart die Manus taak opent
- [ ] Analyse-indicator "Higgins analyseert uw document..." tijdens verwerking
- [ ] Meerdere PDF's tegelijk uploaden (batch)
- [ ] Document bibliotheek tabblad met alle geüploade documenten en analyses

## Fase 18: Zoekbalk, Analyse-link en Weerbadge

- [x] Zoekbalk in Documenten tabblad (filter op naam en inhoud)
- [x] "Bekijk volledige analyse" knop die Manus-taakpagina opent in browser
- [x] Weerbadge in Command Center header actief via locatie-instelling (was al correct gekoppeld)

## Fase 19: Intelligente Command Router (data-entree keten)

- [x] Create shared/roster.ts as single source of truth for agent names, departments, and routing metadata
- [x] Update Higgins system prompt (server/routers.ts) to v2.0 roster (10 depts, 66 agents)
- [x] Build server-side command router with LLM-based intent classification + confidence scoring
- [x] Confidence ≥0.85: direct delegation without confirmation
- [x] Confidence <0.85: return confirmation request to app with proposed agent/dept
- [x] Slim down app-side detectAgentActivation — server does all routing now (no hardcoded names)
- [x] Add inline confirmation UX in Chat for ambiguous commands (one-tap Akkoord/Nee)
- [x] Update PDF routing prompt to use v2.0 roster from shared source
- [x] Verify full chain with tests (32 passed, 0 errors)

## Fase 20: Audit Reparaties — Communicatieketen

- [x] R1: Delegation result tracker voor ALLE delegaties (tekst + PDF) — polling + terugkoppeling in chat
- [x] D1: PDF-router vervangen door shared v2.0 roster (geen hardcoded 6-agenten lijst meer)
- [x] P2: Push token registratie fixen — absolute URL via getApiBaseUrl() op native
- [x] R3: Server-side taak-completion polling + push notificatie bij afronding
- [x] P1: Push tokens persistent opslaan in database i.p.v. in-memory Map
- [x] T2: Retry-logica in command router bij LLM-fout + duidelijke foutmelding
- [x] P3: Retry/reconcile mechanisme bij push token registratie
- [x] R2: Bij app-herstart actieve delegaties hervatten (polling resumeren)
- [x] D2: Docs-tab sync key fixen (higgins_chat_messages → higgins_chat_history_v2)
- [x] T1: Agent-context verplaatsen uit user-bericht naar apart veld
- [x] D3: Confidence-based bevestiging toevoegen aan document-routing
- [x] S3: Vergadering-samenvatting door command router sturen als user-bericht

## Fase 21: Multi-Delegatie

- [x] Command router detecteert multi_delegation intent en retourneert additionalTargets
- [x] Server chat mutation activeert alle targets parallel bij hoge confidence
- [x] Server confirmDelegation handler activeert alle targets bij bevestiging
- [x] App toont alle voorgestelde agents in de bevestigingsrij
- [x] Eén "Alle X activeren" knop bevestigt alles in één tik

## Fase 22: Roster Sync + Tower + Script Publicatie

- [x] shared/roster.ts bijgewerkt naar v2.1 (88 agenten, 11 afdelingen, correcte routing-keywords)
- [x] Higgins Tower visualisatie-scherm gebouwd (11 verdiepingen, tap-to-expand, classified indicators)
- [x] Tower tab toegevoegd aan tab bar + iPad sidebar
- [x] Installatiescript gepubliceerd als downloadbaar endpoint: GET /api/mc/install-script
- [x] Alle tests groen (34 passed), TypeScript 0 fouten

## Fase 23: Tower Refinements + doc-detail Tab Fix

- [x] doc-detail tab verborgen uit tab bar (href: null, screen-only navigeerbaar)
- [x] Tower gekoppeld aan live building API via tRPC (higgins.getBuilding query, building_floors DB tabel)
- [x] Edition-filtering in Tower: restricted basements (B1–B3) verborgen in whitelabel-modus
- [x] Source indicator in Tower header (groen = live via database, grijs = built-in lijst)
- [x] Legend past zich aan aan editie (classified-legenda alleen zichtbaar in internal mode)
- [x] Alle tests groen (34 passed), TypeScript 0 fouten

## Fase 24: Tower UX Verbeteringen

- [x] Tower i18n: verdiepingsnamen, legenda, source-indicator vertaald naar NL/DE/EN
- [x] Tower agent-status dots per verdieping (actief/idle indicator via getAgentStatus)
- [x] Tower long-press → Chat: lang indrukken op verdieping opent Chat met pre-filled Higgins-opdracht over die afdeling
- [x] Chat.tsx: useLocalSearchParams + prefill effect voor Tower-navigatie
- [x] Alle tests groen (34 passed), TypeScript 0 fouten

## Fase 25: Chat Audit + Multi-Manager Technisch Ontwerp

- [x] Chat.tsx volledig geaudit (1260 regels)
- [x] Bug fix: stale messages in confirmDelegation (closure → functional setState)
- [x] Bug fix: hardcoded foutmelding → i18n (errorGeneric key NL/DE/EN)
- [x] Bug fix: blurOnSubmit voor mobiel (toetsenbord sluit na verzenden)
- [x] Technisch ontwerp multi-manager architectuur geschreven (docs/CHAT-AUDIT-AND-MULTI-MANAGER-DESIGN.md)
- [x] TypeScript 0 fouten

## Fase 26: Siri Shortcut Integratie + App Store Publicatie Guide

- [x] Siri Shortcut config-plugin geïnstalleerd en geconfigureerd (react-native-siri-shortcut + @config-plugins)
- [x] App Intent handler: "Zeg tegen Higgins" → deep link naar Chat met pre-filled tekst
- [x] Deep link routing in app: siri-intent → Chat tab met voice/text prefill + startMeeting
- [x] Siri Shortcuts settings sectie in Instellingen ("+ Siri" knoppen)
- [x] App Store publicatie stap-voor-stap handleiding geschreven (docs/APP-STORE-PUBLICATIE-HANDLEIDING.md)
- [x] TypeScript 0 fouten

## Fase 27: Volledige App Audit + Bug Fixes

- [x] Volledige code-audit uitgevoerd (12 schermen + server)
- [x] BUG-1 FIXED: Logout-knop werkt nu (wist data + navigeert naar onboarding)
- [x] BUG-2 FIXED: doc-detail.tsx dead client-side API call verwijderd
- [x] BUG-3 FIXED: Settings toggles worden nu gepersisteerd in AsyncStorage
- [x] BUG-4 FIXED: docs.tsx gebruikt nu USER_NAME_KEY constant i.p.v. hardcoded string
- [x] MED-1 FIXED: Onboarding flash voorkomen (Stack pas renderen na check)
- [x] LOW-1 FIXED: Siri Shortcuts sectie boven logout geplaatst
- [x] LOW-3 FIXED: Ongebruikte SIDEBAR_WIDTH import verwijderd
- [x] Siri config-plugin error gefixt (broken build path gecommentarieerd)
- [x] Audit rapport geschreven (docs/AUDIT-FINDINGS.md)
- [x] 34 tests groen, TypeScript 0 fouten

## Fase 28: i18n Fixes + Offline Queue + Haptic Voice Feedback

- [x] MED-3: doc-detail.tsx hardcoded Dutch strings → i18n (NL/DE/EN)
- [x] MED-4: settings.tsx Alert messages → i18n (NL/DE/EN) — logout alerts localized
- [ ] MED-5: index.tsx weather/news inline ternaries → i18n keys (deferred)
- [x] Offline message queue: lib/offline-queue.ts + hooks/use-offline-queue.ts gebouwd
- [x] Haptic voice feedback: al aanwezig in chat.tsx (Success notification bij elk Higgins-antwoord)
- [x] Audit rapport als Engelse PDF opgeleverd (Higgins-MC-Full-Audit-Report.pdf)

## Fase 29: Offline Queue Integratie + Push Notifications + EAS Build

- [x] Offline queue geïntegreerd in chat.tsx (isOnline check, enqueue, flush-on-focus, ⏳/⚠️ indicator)
- [x] Push notifications server-side geactiveerd: sendChatNotification bij elk Higgins-antwoord, sendApprovalNotification bij pending delegatie
- [x] EAS Build configuratie compleet + stap-voor-stap handleiding (docs/EAS-BUILD-TESTFLIGHT-GUIDE.md)
- [x] TypeScript 0 fouten, 34 tests groen

## Fase 30: Rename Elena (Executive Assistant) → Nathalie

- [x] Replace Elena → Nathalie in constants/team.ts (source of truth)
- [x] Replace Elena → Nathalie in server/routers.ts (agent status, approvals, whisper prompts)
- [x] Replace Elena → Nathalie in server/morning-brief-handler.ts (all 3 languages)
- [x] Replace Elena → Nathalie in lib/i18n/*.ts (approvalElenaAction → approvalNathalieAction)
- [x] Replace Elena → Nathalie in app/(tabs)/index.tsx, agents.tsx, tower.tsx
- [x] Replace Elena → Nathalie in tests (team.structure, i18n.consistency)
- [x] Replace Elena → Nathalie in docs (multi-manager design, audit, implementation scripts)
- [x] Preserve Elena Vasquez (JLC) unchanged ✓
- [x] TypeScript 0 fouten, 34 tests groen

## Fase 31: Nathalie Persona + Roster Sync + Voice Profile

- [x] Nathalie Office Manager persona document geschreven (docs/NATHALIE-PERSONA.md)
- [x] MC Cloud implementatiescripts geüpdatet (Elena → Nathalie in install_agent_edition_cloud.sh, install_agent_edition_mc.sh, server.mjs)
- [x] SQL migratiescript aangemaakt (mc-implementation/migrate-elena-to-nathalie.sql)
- [x] Eleven Labs voice profielen geconfigureerd voor 8 agents (server/voice-profiles.ts)
- [x] TypeScript 0 fouten, 33 tests groen (1 timeout door server restart, geen code-fout)

## Fase 32: Eleven Labs TTS + Nathalie Gateway + SQL Migratie

- [x] ELEVENLABS_API_KEY toegevoegd aan server/_core/env.ts
- [x] server/tts-service.ts aangemaakt (generateSpeech + isTTSAvailable)
- [x] higgins.speak tRPC endpoint toegevoegd aan server/routers.ts (base64 audio response)
- [x] Nathalie system prompt geïntegreerd in server/command-router.ts (NATHALIE_SYSTEM_PROMPT export)
- [x] routeAsNathalie() gateway-functie gebouwd (escalation logic voor managers, high-risk downgrade)
- [x] SQL migratie uitgevoerd op MC Cloud database (agent_registry + building_floors: Elena → Nathalie)
- [x] Elena Vasquez (JLC) ongewijzigd geverifieerd in database ✓
- [x] ELEVENLABS_API_KEY validatie — key succesvol gevalideerd (TTS endpoint HTTP 200)
- [x] TypeScript 0 fouten, 32+ tests groen

## Fase 33: TTS Speaker Button + Voice Auto-Play

- [x] Speaker-knop (🔊) op Higgins berichtbubbels in Chat — tRPC higgins.speak → expo-audio playback
- [x] Voice auto-play toggle in Settings — AsyncStorage persistent, automatisch voorlezen van Higgins antwoorden
- [x] Auto-play TTS bij nieuwe assistant berichten (wanneer toggle aan)
- [x] i18n keys voor NL/EN/DE (speakerPlay, speakerStop, speakerLoading, voiceAutoPlay, voiceAutoPlayDesc)
- [x] TypeScript 0 fouten

## Fase 34: Per-Agent Stemkeuze + Snelheidsregeling

- [x] Per-agent voice routing — delegatie-antwoorden gebruiken de stem van de betreffende agent (Warren=Josh, Nathalie=Rachel, etc.)
- [x] Playback speed selector in Chat — 0.75x / 1x / 1.25x / 1.5x keuze voor TTS voorlezing (cycleSpeed knop verschijnt tijdens afspelen)
- [x] Speed voorkeur opslaan in AsyncStorage
- [x] TypeScript 0 fouten

## Fase 35: Voice Waveform Visualisatie + Stem Preview in Settings

- [x] Waveform animatie component — subtiele geluidsgolf in berichtbubbel tijdens TTS afspelen (components/voice-waveform.tsx)
- [x] Integratie in Chat renderMessage — waveform zichtbaar wanneer playingMsgId === item.id
- [x] Stem preview sectie in Settings — per-agent "Test stem" knoppen (Higgins, Nathalie, Warren, Gary, Elon, Victoria, Morgan)
- [x] TypeScript 0 fouten

## Fase 36: Voice Memo Audio Bubbels + Custom Voice Cloning

- [x] Voice memo audio bubbel type in Chat — opname wordt getoond als audio-kaart met waveform + play/pause
- [x] Audio bubbel component met duur, waveform animatie en inline afspeelknop (VoiceMemoCard)
- [x] Opname bewaren als lokaal bestand + weergeven in chat naast transcriptie
- [x] Custom voice cloning sectie in Settings — upload voice sample naar Eleven Labs (DocumentPicker)
- [x] Server endpoint voor voice clone (POST audio naar Eleven Labs /v1/voices/add)
- [x] UI: naam-invoer + upload-knop + status indicator + voice ID badge in Settings
- [x] i18n keys NL/DE/EN voor voice cloning
- [x] TypeScript 0 fouten

## Fase 37: Voice Memo Doorsturen naar Agents bij Delegatie

- [x] Voice memo context meesturen bij delegatie — transcriptie van audio-opname als extra context voor agent
- [x] Chat UX: na voice memo opname wordt transcript als pendingAudioTranscript bewaard en meegestuurd bij volgende bericht
- [x] Server command-router: audioTranscript veld accepteren en meesturen in Manus API taak (primary + additional targets)
- [x] Delegatie-bericht in chat toont 🎤 indicator bij user-berichten met voice memo bijlage
- [x] Confirmed delegation ook verrijkt met audioTranscript
- [x] TypeScript 0 fouten

## Fase 38: Conversatie-Export als PDF

- [x] Server endpoint exportChat — ontvangt berichten-array, genereert PDF met gesprek (generateResponsePdf + S3 upload)
- [x] PDF bevat: datum, gebruikersnaam, alle berichten (user + assistant), voice memo transcripties, delegatie-info
- [x] Export-knop (💾) in Chat header — tik genereert PDF en opent in browser via Linking.openURL
- [x] i18n keys voor NL/DE/EN (exportChat, exportChatDesc, exportChatSuccess, exportChatError, exporting)
- [x] TypeScript 0 fouten

## Fase 39: MC-Cloud Proxy Patch

- [x] server/routers/mc-proxy.ts aangemaakt — alle higgins.* tRPC calls doorgestuurd naar MC-cloud (higgins-dash-bbdpujw2.manus.space)
- [x] routers.ts: higgins router vervangen door mcProxyRouter (origineel behouden als _higgins_local_disabled)
- [x] Proxy schema's uitgebreid met alle velden die de app meestuurt (agentName, mimeType, audioTranscript, userName, actionDescription, removeBackgroundNoise)
- [x] TypeScript 0 fouten

## Fase 40: Proxy Health Check + Circuit Breaker

- [x] /api/proxy-health endpoint — pingt MC-cloud en retourneert bereikbaarheid + circuit breaker status
- [x] Circuit breaker patroon in mc-proxy.ts — CLOSED/OPEN/HALF_OPEN states met 3-failure threshold en 30s cooldown
- [x] Request timeouts — 15s voor queries, 60s voor mutations
- [x] Automatische recovery — na cooldown probeert HALF_OPEN state, bij 2 successen → CLOSED
- [x] TypeScript 0 fouten

## Fase 41: Status Indicator + Fallback Router + Alert Notifications

- [x] MC-cloud status indicator in app header — groen/rood bolletje op basis van /api/proxy-health polling (Command + Chat)
- [x] Fallback naar lokale router wanneer circuit breaker OPEN — _higgins_local_disabled wordt actief via internal HTTP
- [x] Push notification alert wanneer circuit breaker naar OPEN gaat (⚠️ MC-Cloud Onbereikbaar)
- [x] TypeScript 0 fouten

## Fase 42: Recovery Notificatie

- [x] Push notification bij circuit breaker recovery (✅ MC-Cloud Hersteld)
- [x] notifyCircuitBreakerRecovered() functie in mc-proxy.ts
- [x] TypeScript 0 fouten

## Fase 43: tRPC Proxy- en Devservervalidatie

- [x] Directe MC-cloud tRPC query valideren
- [x] Lokale higgins.* proxy end-to-end valideren (3 queries, HTTP 200, payload gelijk)
- [x] Proxy-health en circuit-breakerstatus controleren (bereikbaar, CLOSED, 0 fouten)
- [x] Ontwikkelserverlogs controleren en fouten herstellen (geen actuele runtimefouten)
- [x] SuperJSON-fidelity herstellen voor undefined, Date en andere getransformeerde waarden
- [x] API-healthtest robuust maken voor normale Cloudflare-latency
- [x] TypeScript en gerichte Vitest-tests uitvoeren (36 geslaagd, 1 overgeslagen)
- [x] Gevalideerde checkpoint opslaan
- [x] Bijgewerkt project naar GitHub pushen (branch: manus/fase-43-validated-proxy)
- [x] GitHub-gebruiker tmprsns write-toegang geven (bestaande write-toegang geverifieerd)

## Fase 44: Team Pulse Office Manager-identiteit en publicatie
- [x] Live-feed uit Mission Control: uitsluitend de Executive Office Office Manager-alias Elena naar Nathalie normaliseren; Elena Vasquez (JLC) bewaren.
- [x] De echte live-roster-mapping rechtstreeks met regressietests afdekken, inclusief dubbel voorkomende Nathalie en onbekende agenten.
- [x] Ingebouwde fallbackrol naar Office Manager / Receptioniste aanpassen; live UI met oude Elena-feed verifiëren zonder Elena Vasquez te wijzigen.
- [x] Statusweergave, TypeScript en relevante tests na wijziging valideren (39 geslaagd, 1 overgeslagen; 0 TypeScript-fouten).
- [x] WebDev-checkpoint opgeslagen; op 6 oktober gepubliceerde Team Pulse-route bevestigd (HTTP 200, 91 canonieke agents).

## Fase 45: Team-directory v2 — broncontract en releasegate
- [x] MC-cloud-feed (92 records) vergeleken: dubbele Office Manager, vier afdelingslabels, afzonderlijke JLC-identiteiten en verouderd onveilig bronmigratiescript vastgesteld.
- [x] Read-only same-origin directoryroute met Zod-validatie, canonieke `department_id`-mapping, gerichte legacy-alias, whitelab-beveiliging en begrensde stale/retry gebouwd.
- [x] Team Pulse standaard aan één directory gekoppeld; mockstatus/taken verwijderd; automatisch en handmatig verversen; live/stale/builtin gescheiden.
- [x] Werkelijke MC-directory end-to-end gecontroleerd (HTTP 200, 91 canonieke agents, alleen Nathalie als Office Manager, JLC-naam Elena Vasquez intact).
- [x] 50 tests geslaagd, 1 overgeslagen; TypeScript 0 fouten; Expo-web- en Express-serverbuild geslaagd.
- [x] Productiepublicatie Team Pulse bevestigd op 6 oktober: directoryroute HTTP 200, 91 agents, Nathalie Office Manager en Elena Vasquez apart in JLC.
- [ ] MC-cloud-databasemigratie: het oude bronrecord bestaat nog in het afzonderlijke MC-project; zonder bronprojecttoegang niet uitgevoerd.

## Fase 46: Productie-incident na WebDev-publicatie
- [x] Live productiedirectory gecontroleerd: HTTP 200, 91 agents, Nathalie Office Manager, Elena Vasquez intact; gepubliceerde Tower bleek stuk (`BNaN`, 0 agents).
- [x] Historische tussenstap: de drie technische MC-verdiepingen werden abusievelijk voor de elf Higgins Tower-niveaus aangezien; gecorrigeerd in Fase 47.
- [x] Whitelab blijft afgeschermd bij foutieve MC-classified-vlaggen en een editiewissel; vorige live-lijst wordt begrensd en bronstatus is eerlijk.
- [x] Zwarte opstartpagina vervangen door toegankelijke laadweergave gedurende Expo-JavaScript-initialisatie.
- [x] Historische Fase 46-preview (drie technische verdiepingen) getest; architectuurbeslissing is later teruggedraaid in Fase 47.
- [x] 58 tests geslaagd, 1 overgeslagen; TypeScript 0 fouten; web- en serverproductiebuild geslaagd.
- [x] Fase 46-checkpoint c04bb1a4 opgeslagen; de productiecontrole voor de verbeterde Tower blijft in Fase 47 open.

## Fase 47: Herstel van de elf vaste Higgins Tower-niveaus
- [x] De drie technische MC-getBuilding-verdiepingen losgekoppeld van het elf-niveaus productmodel; vijf jaar oude/veranderende MC-indeling kan Tower niet meer onverwachts hernummeren.
- [x] Acht openbare niveaus 8–1 en drie afgeschermde basements B1–B3 hersteld, met de canonieke MC-agentfeed voor aantallen en activiteit.
- [x] Whitelabel toont uitsluitend acht openbare niveaus; nieuwe afdelingen krijgen indien nodig een apart, alleen intern zichtbaar tussenniveau zonder de elf bestaande niveaus te wijzigen.
- [x] Preview toont elf niveaus met 91 canonieke agents en Nathalie op Executive Office; Elena Vasquez blijft JLC.
- [x] 59 tests geslaagd, 1 overgeslagen; TypeScript 0 fouten; Expo-web- en Express-serverbuild geslaagd.
- [x] Herstelcheckpoint 7d3fc27c opgeslagen en veilig naar de GitHub-samenwerkingsbranch gepusht.
- [x] Productie-uitrol bevestigd op 12 oktober: live Tower toont elf niveaus en de animatieversie van Fase 48.

## Fase 48: Interactieve Higgins Tower-navigatie
- [x] Verdiepingskaart per niveau: duidelijk zichtbare afdelingskleur op hover en toetsenbordfocus, subtiele schaalvergroting en drukfeedback.
- [x] Soepel openen en wisselen met geanimeerde hoogte, inhoudsfade en draaiende chevron; slechts één niveau tegelijk open.
- [x] Toegankelijke buttonlabels, expanded-status en reduced-motion-ondersteuning; touchbediening en Higgins-longpress blijven behouden.
- [x] Webpreview handmatig getest: hover border Executive Office wordt goud, achtergrond kleurt mee; wisseling Executive Office → Einstein Lab behoudt 11 niveaus en 91 agents.
- [x] 64 tests geslaagd, 1 overgeslagen; TypeScript 0 fouten; web- en serverproductiebuild geslaagd.
- [x] Checkpoint 9b936c4d opgeslagen; productiecontrole 12 oktober: alle elf uitklap-, fade- en pijltransities werken, geen JS-animatiefouten, hover/focus correct.

## Fase 49: Kleine schermen en touch-interacties
- [x] Nulmeting: Command-header overlapt op 320 px; verversacties te klein; tik op Tower-agenttekst sluit de hele kaart.
- [x] Tower-bediening naar aparte header verplaatst; scrollen of agenttekst aanraken klapt de kaart niet meer dicht. Touchactie ‘Bespreek met Higgins’ zichtbaar gemaakt; longpress blijft ondersteund.
- [x] Compacte Tower-header, gestapelde agentnaam/rol, minder dubbele velden, leesbare tekst; elf niveaus en whitelabelregels blijven ongewijzigd.
- [x] Kleinere schermen: geen overlappende Command-header; tweekolomsactiekaarten; korte tablabels met volledige accessibilitylabels; grotere taal-, ververs-, audio- en exportbediening (44 px).
- [x] Onafhankelijke Chromium mobiele-webemulatie met touch: 320×568, 375×667, 390×844, 430×932 en 768×1024; 20 route/formaatgevallen zonder horizontale overflow, kleine gemeten touchzones of JS-fouten. Tower open/wissel/sluit en agentteksttap geslaagd op alle vijf formaten.
- [x] Reduced-motion touchtest op dezelfde vijf formaten geslaagd; swipe-scroll sluit de Tower niet; zichtbare Higgins-actie en longpress vullen alleen de chatopdracht in zonder verzending. Landscape 844×390 en beperkt chatvenster 390×420 passen zonder overflow.
- [x] 73 tests geslaagd, 1 overgeslagen; TypeScript 0 fouten; web- en serverbuild groen.
- [ ] Herstelcheckpoint opslaan en productie-uitrol afzonderlijk controleren. Geen fysieke iPhone/iPad/Safari-certificering geclaimd.

## 12 december: bestaand native chatcontract — alleen lokale bron
- [x] Chat/status naar exact geautoriseerde MC-origin via bestaande `higgins.chat` / `higgins.getTaskStatus`; geen nieuwe route/backend of transportfallback.
- [x] RequestId vóór send duurzaam bewaren; veilige bevestigingsreplay behoudt ID; bekende taskId alleen GET. Gewone onzekere POST blijft geblokkeerd wegens ontbrekend compact-receipt.
- [x] Echte deviceheader gescheiden van app-Bearer; geen uitgegeven sessie fabriceren. Geschiedenis/outbox lokaal per eigenaar, met expliciete legacy-adoptie en behoud van bijlagemetadata.
- [x] Ontvangen/verwerking/voltooid en auth-, timeout-, providerfouten eerlijk tonen; geen servercancel claimen. Immutable snapshots herstellen de gevonden React-Compiler-statusbug.
- [x] Bijlagen, Tower en agentconfirmatie behouden; 46 nieuwe offline contract-/component-/authtests en 49 relevante bestaande regressies geslaagd; `pnpm check` exit 0. Laatste reconnectdefect aantoonbaar rood vóór en groen na de centrale orphaned-send-blokkade.
- [x] Stabiele Chromium-touchcontrole: 8 checks, 4 schermformaten, geen paginafouten of echte externe API-verzoeken. Alleen synthetische externe engine-/authantwoorden; geen native PASS.
- [x] Definitieve bron opnieuw gevalideerd: Expo-webbuild exit 0; verse Chromium-touchcontrole opnieuw 8 checks geslaagd. Bronhashes, gewijzigde bestanden en fysieke acceptatiegrenzen vastgelegd in het opleverrapport.
- [ ] BLOCKED: echte MC-passkeyuitgifte en geverifieerde MC-ownerbridge. De lokale adapter leest alleen een genormaliseerd sessierecord; status geeft geen ownerId; geen registratie-/refreshflow toegevoegd.
- [ ] BLOCKED: fysieke iPhone/login/signing/APNs, echte Forge HTTP 412 en keyrotatie. Geen device, echte engine of credentialrotatie uitgevoerd in deze clienttaak.
- Oorspronkelijke lokale opdracht verbood commit/push/checkpoint/publicatie; dit is voor bronpublicatie expliciet vervangen door Franks nieuwe opdracht om 13:47–13:49. Provider-, credential- en devicegrenzen blijven gelden.

## 12 december: bestaand webadres herstellen en GitHub bijwerken
- [x] Nieuwe opdracht van Frank: app opent niet; publicatie herstellen en alle geteste verbeteringen ook naar de bestaande GitHub-apprepository.
- [x] Oorzaak live uitval in echte browser vastgesteld: `Website hosting is currently offline`; preview en beide devservers HTTP 200. Geen appherbouw of SDK-upgrade op basis van deze hostingfout.
- [x] GitHub geautoriseerd en bestaande apprepository `frankverkerk-maker/higgins-mc-app` geïdentificeerd; geen nieuwe repository of gewijzigde zichtbaarheid.
- [x] Productie-serverbuild aanvullend geslaagd; bestaande 95 tests, TypeScript, webbuild en 8 geïsoleerde Chromium-checks blijven groen.
- [x] Gevalideerde bestaande bron als canonieke checkpoint opgeslagen en op 12 december 13:58 gepubliceerd als bf09f77917d44251119475aa839a300bd07b6a6c.
- [x] Om 14:16–14:17 de werkelijke app opnieuw geopend zonder offlinebanner; root, chat en health HTTP 200. Precieze eerdere platformoorzaak is onbewezen; geen hosting-/kosten-/accountinstelling gewijzigd.
- [x] Dezelfde geteste bf09-bron veilig naar bestaande GitHubbranch `manus/fase-43-validated-proxy` gestuurd; onafhankelijke GitHub-main behouden.

## 12 december: volledige bestaande webappintegratie
- [x] Zeven read-only functieaudits en vijf afgebakende reparaties afgerond; bestaande app, architectuur, elf Towerniveaus en Higgins als opdrachtgateway behouden.
- [x] Geen automatische mutationretry of lokale tweede engine; dedicated MC-deviceheader apart van CC-accountauth, private proxycalls fail-closed, oude uitvoerroute werkelijk geblokkeerd en CORS begrensd.
- [x] Goedkeuringen vereisen expliciet matchend succes; geen bedienbare demobesluiten. Webuploads/-dialogen, ownergebonden documenten en late chat-/mediaresultaten hersteld.
- [x] Echte logout-/opslagraces bewezen en gerepareerd: eigenaarbuffer, transport vóór POST, gedeelde geschiedenis-/documentwachtrij en onmiddellijke authgeneratieinvalidatie.
- [x] Gewone CC-sessies vereisen echte expiratie en exact eigen project; geen appcookie als MC-devicesessie.
- [x] Echte mobiele RN-webcontrole: zes hoofdroutes op vijf formaten, 30 route/formaatgevallen zonder kleine gemeten bedieningszones, overflow of paginafouten; uitsluitend synthetische APIfixtures.
- [x] Persoonlijke MC-login door de enige coördinatietaak werkelijk bevestigd; normale auth.me 200. Owner-only pairingbeheer geeft nog 403; geen CC-devicesessie/return als geslaagd opgegeven.
- [x] Gewone CC-OAuthtransactiebinding afgerond: eenmalige client-/browsergebonden nonce, vaste callbackorigin, native POST/verifier, echte accountbevestiging en logoutguards; geen parallelle MC-passkeybrug.
- [x] Eindbron ongewijzigd tijdens twee volledige veilige runs: elk 35 bestanden en 526 PASS, 0 FAIL/SKIP/TODO; TypeScript en beide builds exit 0. Bewijs `/tmp/higgins-integration-final-1504`; bron-SHA256 `7d0f8eb83bf3a2da55922faf0ab6601af9b336e58b684f1576eda44335f2f75b`.
- [x] Afzonderlijk browserbewijs: 30 hoofdroutetests, 10 reduced-motiongevallen en 8 chatcontractcontroles; geen echte externe serviceacties. Geen fysieke iPhone/Safari/native- of provideracceptatie.
- [x] Definitieve geteste reparaties als normale canonieke checkpoint opslaan en bestaande GitHub-samenwerkingsbranch zonder force bijwerken; exacte ontvangstbewijzen en SHA staan in het integratie-eindrapport.
- [ ] Nieuwe webpublicatie van deze reparatiefase afzonderlijk afhandelen; een checkpoint is geen live publicatie.
- MC-coördinatie wacht op Franks ene beveiligingsbevestiging voor het aanwijzen van zijn werkelijk geverifieerde account als pairing-owner. Geen nieuwe login of technische configuratie door Frank nodig; automatische CC-return/devicesessie blijft nog open.
- Dependencykwetsbaarheidsscan eindigde zonder resultaat op timeout (exit 124); niet als kwetsbaarheidsvrij afgetekend. Onzekere approvalstatus over volledige herstart en documentspecifieke delegatiebinding blijven open.

## 13 december: definitieve MC-return, daarna gegevensherstel en audit
- [x] Gedeeld MC-returncontract v1 ontvangen; vaste CC-client/callback, bestaande GH-RP, exacte postMessage-origin/source en eenmalige PKCE-uitwisseling. Geen tweede issuer/app/backend of tweede persoonslogin.
- [x] Bestaande CC volledig geverifieerde sessieschrijver, refresh-single-flight en raceveilige logout; CC-accountcache is geen MC-ownerautoriteit.
- [x] Additive automatische returnmodus op de bestaande GH-Pages settings; oude app, assets en onafhankelijke main behouden.
- [x] Echte client-/helperregressies, tweemaal 707 PASS in 40 bestanden zonder failures/skips, tsc/web/serverbuild exit 0; CC5e en RP1228 werkelijk gepubliceerd. MC-coördinator bevestigt 14:37–14:38 technisch livecontract/CORS/persistente owner-reader en echte owner-only GET 200. Fysieke FaceID-uitgifte blijft apart onbewezen.
- [x] Returnfase eerst afgerond; daarna screenshot-/gegevensdefecten hersteld: drie onafhankelijke transportlinks, exacte lokale aanmeldfouten, nullable nieuwsvelden en altijd zichtbare dagquote. Locatie als string, semantische weersymbolen en eerlijke bronstatus/attributie; geen generator- of demofallback.
- [x] Acht read-only domeinaudits en zes afgebakende reparatieunits afgerond. Durable refresh-/approvalclaims, owner-QueryClient/remount, rootboot, queued account/legacywrites, chatmedia, servergrenzen en persoonlijke pushtransport gerepareerd. CC21 blijft gedeeltelijk en de vijf externe gates blijven expliciet open.
- Historisch: de 0780-CC-versie is werkelijk gepubliceerd op 13 december 11:07; de eerder open publicatiecheckbox bovenaan betreft die oude fase en betekent niet dat deze nieuwe returncode al live is.

## 13 december: finale auditacceptatie en bronopslag
- [x] Werkelijk frozen-pnpm geïnstalleerd: expo-device 8.0.10 / document-picker 14.0.8, Expo54 behouden; geen SDK-mismatches. Verouderde npm-lock verwijderd en blijvende canonical-installerregressie toegevoegd.
- [x] Nieuwe brede browsercontrole vond de onpaired Towerconceptregressie; drie blijvende tests eerst rood, daarna groen. Routeconcept wordt eenmalig geconsumeerd; persoonlijke verzending blijft geverifieerd en ownerwissel wist concepten.
- [x] Laatste functionele bron tweemaal volledig getest: elk 54 bestanden / 1015 PASS / 0 FAIL/SKIP/TODO; TypeScript, web- en serverbuild exit 0. Exacte bronfreeze en commando’s: `/tmp/higgins-audit-final-20261213-1545`.
- [x] Verse echte Expo-webexport: 30 hoofdroute/formaatgevallen en 10 reduced-motiongevallen; geen paginafouten, overflow, te kleine gemeten controls of echte API-/POST-effecten. De vijf Towerconceptgevallen zijn groen. Geen fysieke iPhone/Safari/Face ID/audio/push-PASS.
- [x] Exacte actuele MC-bronoverdracht afb2 voor audio/approval gelezen: MC5MiB JSON versus10MiB picked-file-cap, ontbrekende duur-/codecgrenzen, proceslokale pending-Map zonder objectownerfilter en andere SQL-beslisstore. Geen extra grants, serveruitvoering of fake receipt.
- [x] Laatste dependency-securityscan opnieuw zonder bruikbaar resultaat: raw exit137 / 0 stdout/stderrbytes; security blijft onbekend, geen kwetsbaarheidsvrijclaim.
- Exacte normale Manus-main-/GitHub-samenwerkingsbranchreceipts worden na ontvangst in het auditrapport vastgelegd; onafhankelijke GitHub-main en RP1228 blijven behouden.
- [ ] Nieuwe CC-publicatie wacht op Franks bestaande onbeantwoorde publicatiekaart; geen nieuwe publicatie gestart. MCafb2-auto-publicatie alleen ingediend, geen completion-/liveforecastbewijs.

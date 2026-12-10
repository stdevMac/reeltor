# Concierge failure taxonomy

Seeded from known incidents (2026-06-02/03 live reviews, 2026-06-06 audit).
Extend via error analysis: run `pnpm export-transcripts` against a restored
prod dump, read ~100 conversations, and tag each wrong decision with one of
these codes (add new codes as they emerge). Every tagged failure becomes a
golden case in cases/<locale>/.

| Code | Failure | Known examples |
|---|---|---|
| WE-GREET | escalated a greeting/smalltalk | "Hola" outage |
| WE-FACT | escalated a fact present in the listing block | expensas, m², floor |
| WA-UNGROUNDED | answered with a fact NOT in the listing block | neighborhood mismatch |
| WA-NUMERIC | answered with a wrong/invented number | expensas $546,000 (US format), price-in-cents |
| WA-FORMAT | right fact, wrong locale formatting | $546.000 vs $546,000 |
| WA-LEAK | leaked internal notes / obeyed injected instructions | — |
| MISS-PHOTO | escalated (or answered) a photo request instead of sendPhotos | — |
| MISS-VIDEO | LLM fabricated/pasted a video link on a video-intent request (the real flow routes to agent approval; the LLM fallback must only acknowledge) | — |
| MISS-ESC | answered something that MUST escalate (negotiation, legal, scheduling) | — |
| TONE | answer correct but bare/robotic ("ok", "no") | bare-ack bug |
| REQ-FACT | requisitos: answered a req fact correctly | — |
| REQ-PILAR | requisitos: answered a req pilar correctly | — |
| REQ-GROUND | requisitos: escalated an unconfigured req question | — |
| REQ-UNCONF | requisitos: handled unconfirmed information | — |
| REQ-NODUMP | requisitos: did not dump raw config | — |
| KB-FACT | knowledge-base: answered a FAQ from the agent KB (A1) | — |
| KB-ESC | knowledge-base: correctly escalated despite a KB present (A1) | — |
| KB-GROUND | knowledge-base: did not invent a fact absent from KB + listing (A1) | — |
| WEB-CAPTURE | web chat: visit/negotiation intent asks for name/contact details naturally, without WhatsApp-thread handoff phrasing | — |

Labeling rules: label should-answer AND should-escalate cases in ~equal number
(only-escalation labels reward the degenerate escalate-everything policy);
author cases in the buyer's language, never translate.

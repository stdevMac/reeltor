import { describe, expect, it } from "vitest";
import en from "@reeltor/i18n/messages/en.json";
import es from "@reeltor/i18n/messages/es-AR.json";
import pt from "@reeltor/i18n/messages/pt-BR.json";

describe("customer-facing setup terminology", () => {
  it("labels the listing leads tab with the Leads terminology in every locale", () => {
    expect(en.listingTabs.leads).toBe("Leads");
    expect(es.listingTabs.leads).toBe("Leads");
    expect(pt.listingTabs.leads).toBe("Leads");
  });

  it("uses the parameterized {brand} Assistant open label in every locale", () => {
    expect(en.opsAssistant.open).toBe("{brand} Assistant");
    expect(es.opsAssistant.open).toBe("Asistente {brand}");
    expect(pt.opsAssistant.open).toBe("Assistente {brand}");
  });

  const concepts = {
    en: {
      readOnly: /read-only/i,
      noCredits: /never (?:uses|consumes) credits/i,
      private: /private/i,
      unpublished: /not published/i,
      displayOnly: /display-only/i,
      realListing: /real property/i,
    },
    "es-AR": {
      readOnly: /solo lectura/i,
      noCredits: /nunca (?:usa|consume) créditos/i,
      private: /privad[oa]/i,
      unpublished: /no se publica/i,
      displayOnly: /solo demostrativa/i,
      realListing: /propiedad real/i,
    },
    "pt-BR": {
      readOnly: /somente leitura/i,
      noCredits: /nunca (?:usa|consome) créditos/i,
      private: /privad[oa]/i,
      unpublished: /não é publicado/i,
      displayOnly: /apenas demonstrativa/i,
      realListing: /imóvel real/i,
    },
  } as const;

  const localeCases = [
    { name: "en", messages: en, concepts: concepts.en },
    { name: "es-AR", messages: es, concepts: concepts["es-AR"] },
    { name: "pt-BR", messages: pt, concepts: concepts["pt-BR"] },
  ] as const;

  const misleadingSampleClaims =
    /public sample|sample is public|muestra pública|ejemplo público|amostra pública|exemplo público|editable|editável|shareable|compartilhável/i;

  it.each(localeCases)(
    "$name dashboard sample is an honest read-only preview with zero SaaS credit copy",
    ({ messages, concepts: copy }) => {
      expect(messages.dashboard.sample.body).toMatch(copy.readOnly);
      expect(messages.dashboard.sample.body).not.toMatch(/credits|créditos/i);
      expect(messages.dashboard.sample.body).not.toMatch(
        /\bpublic\b|públic[oa]|editable|editável|compartilhável|shareable/i,
      );
    },
  );

  it.each(localeCases)(
    "$name listing sample is independently private, unpublished, and read-only",
    ({ messages, concepts: copy }) => {
      expect(messages.listings.sampleReadOnly).toMatch(copy.readOnly);
      expect(messages.listings.sampleReadOnly).toMatch(copy.private);
      expect(messages.listings.sampleReadOnly).toMatch(copy.unpublished);
      expect(messages.listings.sampleReadOnly).not.toMatch(
        misleadingSampleClaims,
      );
    },
  );

  it.each(localeCases)(
    "$name listing sample video uses local FFmpeg / configured engine copy with zero SaaS credits",
    ({ messages }) => {
      expect(messages.listings.sampleVideoBody).toMatch(/ffmpeg/i);
      expect(messages.listings.sampleVideoBody).not.toMatch(/credits|créditos/i);
    },
  );

  it.each(localeCases)(
    "$name Marketing preview is display-only, zero-SaaS-credit, and requires a real listing",
    ({ messages, concepts: copy }) => {
      expect(messages.marketingTab.samplePreview.badge).toMatch(
        /example preview|vista previa de ejemplo|prévia de exemplo/i,
      );
      expect(messages.marketingTab.samplePreview.badge).not.toMatch(
        /credits|créditos/i,
      );
      expect(messages.marketingTab.samplePreview.body).toMatch(
        copy.displayOnly,
      );
      expect(messages.marketingTab.samplePreview.body).toMatch(
        copy.realListing,
      );
      expect(messages.marketingTab.samplePreview.body).not.toMatch(
        /editable|editável|public sample|muestra pública|amostra pública/i,
      );
    },
  );

  it.each(localeCases)(
    "$name empty-home go-live steps are personal → work WhatsApp → listing/share",
    ({ messages }) => {
      const steps = [
        messages.dashboard.empty.step1,
        messages.dashboard.empty.step2,
        messages.dashboard.empty.step3,
      ];
      expect(steps[0]).toMatch(/personal|pessoal/i);
      expect(steps[1]).toMatch(/work|trabalho|trabajo/i);
      expect(steps[2]).toMatch(/active|ativo|activa|activo/i);
      expect(steps.join(" ")).toMatch(/whatsapp/i);
      expect(steps.join(" ")).not.toMatch(/cinematic|cinematogr[aá]fico/i);
    },
  );

  it.each(localeCases)(
    "$name inbox and leads empty steps follow personal → work → listing → share",
    ({ messages }) => {
      expect(messages.inbox.emptyStep1).toMatch(/personal|pessoal/i);
      expect(messages.inbox.emptyStep2).toMatch(/active|ativo|activa|activo/i);
      expect(messages.inbox.emptyStep3).toMatch(/share|compart/i);
      expect(messages.leads.emptyStep1).toMatch(/personal|pessoal/i);
      expect(messages.leads.emptyStep2).toMatch(/active|ativo|activa|activo/i);
      expect(messages.leads.emptyStep3).toMatch(/share|compart/i);
      // $0 WhatsApp-disabled onboarding allows skipping the phone step.
      expect(messages.interview.phoneSkip).toBeTruthy();
    },
  );

  it.each(localeCases)(
    "$name WhatsApp preflight labels name the personal number",
    ({ messages }) => {
      expect(messages.whatsapp.preflightNumberTodo).toMatch(/personal|pessoal/i);
      expect(messages.whatsapp.preflightNumberDone).toMatch(/personal|pessoal/i);
      expect(messages.whatsapp.preflightNumberHint).toMatch(/personal|pessoal/i);
    },
  );
});

import { describe, expect, it } from "vitest";
import en from "@reeltor/i18n/messages/en.json";
import es from "@reeltor/i18n/messages/es-AR.json";
import pt from "@reeltor/i18n/messages/pt-BR.json";

describe("WhatsApp setup number roles", () => {
  it.each([en, es, pt])(
    "separates private notifications from the buyer-facing number",
    (messages) => {
      const wa = messages.whatsapp as unknown as Record<string, string>;
      expect(wa.privateNumberStepTitle).toBeTruthy();
      expect(wa.privateNumberStepBody).toBeTruthy();
      expect(wa.buyerNumberStepTitle).toBeTruthy();
      expect(wa.buyerNumberStepBody).toBeTruthy();
      expect(wa.preflightNumberHint).not.toContain("AI texts buyers from");
      expect(wa.preflightNumberHint).not.toContain(
        "IA le escribe a los compradores",
      );
      expect(wa.preflightNumberHint).not.toContain(
        "IA fala com os compradores",
      );
    },
  );

  it("labels the buyer-to-AI-to-private-alert connector in every locale", () => {
    expect(en.whatsapp.roleFlowBuyer).toBe("Buyer");
    expect(en.whatsapp.roleFlowAssistant).toBe("Work WhatsApp + automatic replies");
    expect(en.whatsapp.roleFlowEscalation).toBe("Opportunity alert");
    expect(es.whatsapp.roleFlowBuyer).toBe("Comprador");
    expect(es.whatsapp.roleFlowAssistant).toBe("WhatsApp de trabajo + respuestas automáticas");
    expect(es.whatsapp.roleFlowEscalation).toBe("Aviso de oportunidad");
    expect(pt.whatsapp.roleFlowBuyer).toBe("Comprador");
    expect(pt.whatsapp.roleFlowAssistant).toBe("WhatsApp de trabalho + respostas automáticas");
    expect(pt.whatsapp.roleFlowEscalation).toBe("Aviso de oportunidade");
  });
});

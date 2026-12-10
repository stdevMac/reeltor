// @vitest-environment happy-dom

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WhatsappRoleFlow } from "./whatsapp-role-flow";

describe("WhatsappRoleFlow", () => {
  it("renders the message journey as a named three-step list", () => {
    render(
      <WhatsappRoleFlow
        ariaLabel="How messages flow"
        buyerLabel="Buyer"
        assistantLabel="Work WhatsApp + AI"
        escalationLabel="Opportunity alert"
        privateAlertDetail="Private number only"
      />,
    );

    const flow = screen.getByRole("list", { name: "How messages flow" });
    expect(flow).toBeTruthy();
    const steps = screen.getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(steps.map((item) => item.dataset.role)).toEqual([
      "buyer",
      "assistant",
      "alert",
    ]);
    expect(steps.map((item) => item.textContent)).toEqual([
      "Buyer",
      "Work WhatsApp + AI",
      "Opportunity alertPrivate number only",
    ]);
    expect(steps[0]?.className).toContain("pb-5");
    expect(steps[1]?.className).toContain("pb-5");
    expect(steps[2]?.className).not.toContain("pb-5");
  });
});

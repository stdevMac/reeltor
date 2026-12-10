import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = ["en", "es-AR", "pt-BR"] as const;

function teamErrors(locale: string): Record<string, string> {
  const path = join(
    __dirname,
    "../../../../../../../../packages/i18n/src/messages",
    `${locale}.json`,
  );
  return JSON.parse(readFileSync(path, "utf8")).team.errors as Record<
    string,
    string
  >;
}

describe("team offboarding i18n (fence + not_found)", () => {
  it.each(LOCALES)(
    "%s explains viewer target and active-work demotion failures",
    (locale) => {
      expect(teamErrors(locale).viewer_read_only).toEqual(
        expect.stringMatching(/\S/),
      );
      expect(teamErrors(locale).active_team_work).toEqual(
        expect.stringMatching(/\S/),
      );
    },
  );

  it.each(LOCALES)(
    "%s exposes workspace_mutation_in_progress with wait-for-generation/provider guidance",
    (locale) => {
      const msg = teamErrors(locale).workspace_mutation_in_progress;
      expect(
        msg,
        `${locale}.team.errors.workspace_mutation_in_progress`,
      ).toEqual(expect.stringMatching(/\S/));
      if (locale === "en") {
        expect(msg).toMatch(/generation or provider/i);
        expect(msg).toMatch(/wait/i);
      } else if (locale === "es-AR") {
        expect(msg).toMatch(/generaci[oó]n|proveedor/i);
        expect(msg).toMatch(/esper/i);
      } else {
        expect(msg).toMatch(/gera[cç][aã]o|provedor/i);
        expect(msg).toMatch(/aguard/i);
      }
    },
  );

  it.each(LOCALES)("%s exposes a stable team not_found message", (locale) => {
    const msg = teamErrors(locale).not_found;
    expect(msg, `${locale}.team.errors.not_found`).toEqual(
      expect.stringMatching(/\S/),
    );
    if (locale === "en") {
      expect(msg).toMatch(/team record|could not be found/i);
    } else if (locale === "es-AR") {
      expect(msg).toMatch(/equipo|encontr/i);
    } else {
      expect(msg).toMatch(/equipe|encontr/i);
    }
  });
});

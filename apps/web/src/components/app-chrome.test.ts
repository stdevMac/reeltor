import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_BADGE,
  APP_BTN_GHOST,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
  APP_INPUT,
  APP_KEYCAP,
  APP_PANEL,
} from './app-chrome';

describe('APP_EYEBROW', () => {
  it('uses clean sentence-case sans without uppercase or wide tracking', () => {
    expect(APP_EYEBROW).toBe('text-xs font-medium tracking-normal');
    expect(APP_EYEBROW).not.toContain('font-mono');
    expect(APP_EYEBROW).not.toContain('uppercase');
    expect(APP_EYEBROW).not.toMatch(/tracking-\[0\./);
  });

  it('exports shared warm-stone chrome tokens on the 4px nested radius scale', () => {
    expect(APP_CARD).toContain('rounded-2xl');
    expect(APP_CARD).toContain('bg-surface');
    expect(APP_PANEL).toContain('rounded-xl');
    expect(APP_PANEL).toContain('bg-surface-elevated');
    expect(APP_BTN_PRIMARY).toContain('rounded-lg');
    expect(APP_BTN_PRIMARY).toContain('bg-sand-200');
    expect(APP_BTN_PRIMARY).not.toContain('transition-all');
    expect(APP_BTN_SECONDARY).toContain('rounded-lg');
    expect(APP_BTN_SECONDARY).toContain('bg-surface-elevated');
    expect(APP_BTN_GHOST).toContain('rounded-lg');
    expect(APP_INPUT).toContain('rounded-lg');
    expect(APP_KEYCAP).toContain('rounded-md');
    expect(APP_KEYCAP).toContain('font-mono');
    expect(APP_BADGE).toContain('rounded-md');
  });

  it('is the settings Field and Team section label', () => {
    const settings = readFileSync(
      resolve(__dirname, '../app/[locale]/app/settings/page.tsx'),
      'utf8',
    );
    const team = readFileSync(
      resolve(__dirname, '../app/[locale]/app/team/page.tsx'),
      'utf8',
    );
    expect(settings).toContain('APP_EYEBROW');
    expect(settings).toMatch(
      /function Field\([\s\S]*className=\{`block \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(team).toContain('APP_EYEBROW');
    expect(team).not.toMatch(
      /<h2 className="font-mono text-\[11px\] uppercase tracking-\[0\.16em\]/,
    );
  });

  it('is the Availability field and section label', () => {
    const editor = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/availability/AvailabilityEditor.tsx',
      ),
      'utf8',
    );
    const tzForm = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/availability/_components/timezone-form.tsx',
      ),
      'utf8',
    );
    expect(editor).toContain('APP_EYEBROW');
    expect(editor).not.toMatch(
      /block font-mono text-\[10\.5px\] uppercase tracking-\[0\.16em\] text-neutral-400/,
    );
    expect(tzForm).toContain('APP_EYEBROW');
    expect(tzForm).toMatch(
      /className=\{`block \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
  });

  it('is the WhatsApp section and status label', () => {
    const whatsapp = readFileSync(
      resolve(__dirname, '../app/[locale]/app/whatsapp/page.tsx'),
      'utf8',
    );
    expect(whatsapp).toContain('APP_EYEBROW');
    expect(whatsapp).toMatch(
      /<h3 className=\{`\$\{APP_EYEBROW\} text-neutral-400`\}>/,
    );
    expect(whatsapp).not.toMatch(
      /<h3 className="font-mono text-\[11px\] uppercase tracking-\[0\.18em\]/,
    );
  });

  it('is the Inbox count and conversation context label', () => {
    const inbox = readFileSync(
      resolve(__dirname, '../app/[locale]/app/inbox/page.tsx'),
      'utf8',
    );
    const leadContext = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/inbox/[id]/_components/lead-context.tsx',
      ),
      'utf8',
    );
    expect(inbox).toContain('APP_EYEBROW');
    expect(inbox).toMatch(
      /className=\{`mt-2 \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(leadContext).toContain('APP_EYEBROW');
    expect(leadContext).not.toMatch(
      /font-mono text-\[10px\] uppercase tracking-\[0\.18em\] text-neutral-500/,
    );
  });

  it('is the Leads count and section label', () => {
    const leads = readFileSync(
      resolve(__dirname, '../app/[locale]/app/leads/page.tsx'),
      'utf8',
    );
    const leadDetail = readFileSync(
      resolve(__dirname, '../app/[locale]/app/leads/[id]/page.tsx'),
      'utf8',
    );
    expect(leads).toContain('APP_EYEBROW');
    expect(leads).toMatch(
      /className=\{`mt-2 \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(leadDetail).toContain('APP_EYEBROW');
    expect(leadDetail).not.toMatch(
      /<h2 className="font-mono text-\[11px\] uppercase tracking-\[0\.18em\]/,
    );
  });

  it('is the listing editor section and field label', () => {
    const form = readFileSync(
      resolve(__dirname, '../app/[locale]/app/listings/_form.tsx'),
      'utf8',
    );
    const listingDetail = readFileSync(
      resolve(__dirname, '../app/[locale]/app/listings/[id]/page.tsx'),
      'utf8',
    );
    const videoPanel = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/listings/[id]/_components/video-panel.tsx',
      ),
      'utf8',
    );
    expect(form).toContain('APP_EYEBROW');
    expect(form).toMatch(
      /className=\{`flex items-center justify-between \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(form).not.toMatch(
      /<h2 className="font-mono text-\[10\.5px\] uppercase tracking-\[0\.18em\]/,
    );
    expect(listingDetail).toContain('APP_EYEBROW');
    expect(listingDetail).not.toMatch(
      /<h2 className="font-mono text-\[11px\] uppercase tracking-\[0\.18em\]/,
    );
    expect(videoPanel).toContain('APP_EYEBROW');
    expect(videoPanel).not.toMatch(
      /<h2 className="font-mono text-\[11px\] uppercase tracking-\[0\.18em\]/,
    );
    const mediaEditor = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/listings/[id]/_components/media-editor-panel.tsx',
      ),
      'utf8',
    );
    expect(mediaEditor).toContain('APP_EYEBROW');
    expect(mediaEditor).toMatch(
      /className=\{`\$\{APP_EYEBROW\} text-sand-200`\}/,
    );
    expect(mediaEditor).not.toMatch(
      /<label htmlFor="media-editor-roomtag" className="font-mono text-\[10\.5px\] uppercase tracking-\[0\.18em\]/,
    );
  });

  it('is the listings count and company owner/stat caption', () => {
    const listingsIndex = readFileSync(
      resolve(__dirname, '../app/[locale]/app/listings/page.tsx'),
      'utf8',
    );
    const companyList = readFileSync(
      resolve(__dirname, '../app/[locale]/app/listings/company/page.tsx'),
      'utf8',
    );
    const companyDetail = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/listings/company/[id]/page.tsx',
      ),
      'utf8',
    );
    expect(listingsIndex).toContain('APP_EYEBROW');
    expect(listingsIndex).toMatch(
      /className=\{`mt-2 \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(companyList).toContain('APP_EYEBROW');
    expect(companyList).toMatch(
      /className=\{`mb-2 \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(companyDetail).toMatch(
      /className=\{`mt-1\.5 \$\{APP_EYEBROW\} text-neutral-400`\}/,
    );
    expect(companyDetail).not.toMatch(
      /font-mono text-\[10px\] uppercase tracking-\[0\.12em\] text-neutral-400/,
    );
  });

  it('is the import watermark notice caption', () => {
    const createPage = readFileSync(
      resolve(__dirname, '../app/[locale]/app/listings/new/page.tsx'),
      'utf8',
    );
    expect(createPage).toContain('APP_EYEBROW');
    expect(createPage).toMatch(
      /className=\{`\$\{APP_EYEBROW\} text-neutral-500`\}/,
    );
    expect(createPage).not.toMatch(
      /<p className="font-mono text-\[10\.5px\] uppercase tracking-\[0\.14em\] text-neutral-500">/,
    );
  });

  it('is the location-picker no-pin caption', () => {
    const picker = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/listings/_location-picker.tsx',
      ),
      'utf8',
    );
    expect(picker).toContain('APP_EYEBROW');
    expect(picker).toMatch(
      /className=\{`\$\{APP_EYEBROW\} text-neutral-500`\}/,
    );
    expect(picker).not.toMatch(
      /className="mt-3 font-mono text-\[10\.5px\] uppercase tracking-\[0\.16em\]/,
    );
    expect(picker).toMatch(
      /aria-expanded=\{showAdvanced\}[\s\S]*?text-xs font-medium/,
    );
  });

  it('is the remaining dashboard section and field label', () => {
    const videoResult = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/videos/[id]/_components/video-result.tsx',
      ),
      'utf8',
    );
    const prefRow = readFileSync(
      resolve(
        __dirname,
        '../app/[locale]/app/leads/[id]/_components/editable-pref-row.tsx',
      ),
      'utf8',
    );
    expect(videoResult).toContain('APP_EYEBROW');
    expect(videoResult).not.toMatch(
      /<h2 className="font-mono text-\[11px\] uppercase tracking-\[0\.18em\]/,
    );
    expect(prefRow).toContain('APP_EYEBROW');
    expect(prefRow).not.toMatch(
      /<dt className="font-mono text-\[10\.5px\] uppercase tracking-\[0\.16em\]/,
    );
  });
});

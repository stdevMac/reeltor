import { describe, expect, it } from 'vitest';
import { parseLeadImport } from './lead-import-parse';

describe('parseLeadImport', () => {
  it('parses a CSV with a header row in any column order', () => {
    const csv = 'phone,name,notes\n+54 9 11 2222 3333,Ana Gomez,Wants Palermo\n';
    expect(parseLeadImport(csv, 'text/csv')).toEqual({
      contacts: [
        {
          phoneE164: '+5491122223333',
          name: 'Ana Gomez',
          notes: 'Wants Palermo',
        },
      ],
      skipped: [],
    });
  });

  it('accepts localized header names', () => {
    const csv = 'nombre,telefone,observacoes\nJoao,+55 11 99999 8888,Quer Moema\n';
    const parsed = parseLeadImport(csv, 'text/csv');
    expect(parsed.contacts[0]).toEqual({
      phoneE164: '+5511999998888',
      name: 'Joao',
      notes: 'Quer Moema',
    });
  });

  it('skips rows with no usable phone and reports why', () => {
    const csv = 'name,phone\nNo Phone,\nBad,12\n';
    const parsed = parseLeadImport(csv, 'text/csv');
    expect(parsed.contacts).toHaveLength(0);
    expect(parsed.skipped).toEqual([
      { row: 2, reason: 'missing_phone' },
      { row: 3, reason: 'invalid_phone' },
    ]);
  });

  it('parses a vCard export', () => {
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Maria Silva',
      'TEL;TYPE=CELL:+55 21 98888 7777',
      'NOTE:Interested in Copacabana',
      'END:VCARD',
    ].join('\r\n');
    expect(parseLeadImport(vcf, 'text/vcard').contacts).toEqual([
      {
        phoneE164: '+5521988887777',
        name: 'Maria Silva',
        notes: 'Interested in Copacabana',
      },
    ]);
  });

  it('deduplicates the same phone inside one file', () => {
    const csv = 'phone,name\n+5491122223333,A\n+54 9 11 2222 3333,B\n';
    expect(parseLeadImport(csv, 'text/csv').contacts).toHaveLength(1);
  });

  it('caps the batch so one paste cannot create ten thousand leads', () => {
    const rows = Array.from(
      { length: 600 },
      (_, i) => `+54911222${String(i).padStart(5, '0')},N${i}`,
    );
    const parsed = parseLeadImport(`phone,name\n${rows.join('\n')}`, 'text/csv');
    expect(parsed.contacts).toHaveLength(500);
    // Header is row 1; data rows 2..601. First 500 contacts fill rows 2..501;
    // batch_limit skips run from 502..601.
    expect(parsed.skipped.at(-1)).toEqual({ row: 601, reason: 'batch_limit' });
  });

  it('parses the semicolon CSV Excel writes in es-AR and pt-BR', () => {
    const csv = 'nombre;telefono;notas\nAna;+54 9 11 2222 3333;Palermo, 2 amb\n';
    expect(parseLeadImport(csv, 'text/csv').contacts).toEqual([
      { phoneE164: '+5491122223333', name: 'Ana', notes: 'Palermo, 2 amb' },
    ]);
  });

  it('reads grouped vCard properties from Apple Contacts', () => {
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Ana Gomez',
      'item1.TEL;type=pref:+54 9 11 2222 3333',
      'item1.X-ABLabel:WhatsApp',
      'END:VCARD',
    ].join('\n');
    const [contact] = parseLeadImport(vcf, 'text/vcard').contacts;
    expect(contact?.phoneE164).toBe('+5491122223333');
  });
});

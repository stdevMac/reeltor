import { describe, expect, it } from 'vitest';
import { decodeImportFile, parseLeadImport } from './lead-import-parse';

describe('parseLeadImport', () => {
  it('parses a CSV with a header row in any column order', () => {
    const csv = 'phone,name,notes\n+54 9 11 2222 3333,Ana Gomez,Wants Palermo\n';
    expect(parseLeadImport(csv, 'text/csv', 'AR')).toEqual({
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
    const parsed = parseLeadImport(csv, 'text/csv', 'AR');
    expect(parsed.contacts[0]).toEqual({
      phoneE164: '+5511999998888',
      name: 'Joao',
      notes: 'Quer Moema',
    });
  });

  it('skips rows with no usable phone and reports why', () => {
    const csv = 'name,phone\nNo Phone,\nBad,12\n';
    const parsed = parseLeadImport(csv, 'text/csv', 'AR');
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
    expect(parseLeadImport(vcf, 'text/vcard', 'AR').contacts).toEqual([
      {
        phoneE164: '+5521988887777',
        name: 'Maria Silva',
        notes: 'Interested in Copacabana',
      },
    ]);
  });

  it('deduplicates the same phone inside one file', () => {
    const csv = 'phone,name\n+5491122223333,A\n+54 9 11 2222 3333,B\n';
    expect(parseLeadImport(csv, 'text/csv', 'AR').contacts).toHaveLength(1);
  });

  it('caps the batch so one paste cannot create ten thousand leads', () => {
    const rows = Array.from(
      { length: 600 },
      (_, i) => `+54911222${String(i).padStart(5, '0')},N${i}`,
    );
    const parsed = parseLeadImport(`phone,name\n${rows.join('\n')}`, 'text/csv', 'AR');
    expect(parsed.contacts).toHaveLength(500);
    // Header is row 1; data rows 2..601. First 500 contacts fill rows 2..501;
    // batch_limit skips run from 502..601.
    expect(parsed.skipped.at(-1)).toEqual({ row: 601, reason: 'batch_limit' });
  });

  it('parses the semicolon CSV Excel writes in es-AR and pt-BR', () => {
    const csv = 'nombre;telefono;notas\nAna;+54 9 11 2222 3333;Palermo, 2 amb\n';
    expect(parseLeadImport(csv, 'text/csv', 'AR').contacts).toEqual([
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
    const [contact] = parseLeadImport(vcf, 'text/vcard', 'AR').contacts;
    expect(contact?.phoneE164).toBe('+5491122223333');
  });

  it('keeps a quoted note that spans lines in one row', () => {
    const csv = 'phone,name,notes\r\n+5491122223333,Ana,"Wants 2 beds\r\nand a ""patio"""\r\n+5491122224444,Luz,\r\n';
    expect(parseLeadImport(csv, 'text/csv', 'AR').contacts).toEqual([
      { phoneE164: '+5491122223333', name: 'Ana', notes: 'Wants 2 beds\nand a "patio"' },
      { phoneE164: '+5491122224444', name: 'Luz', notes: null },
    ]);
  });

  it("reads numbers without a country code in the agent's market", () => {
    const phones = (csv: string, market: 'AR' | 'BR' | 'US') =>
      parseLeadImport(`phone\n${csv}`, 'text/csv', market).contacts.map((c) => c.phoneE164);
    expect(phones('11 5555-4444', 'AR')).toEqual(['+5491155554444']);
    expect(phones('5491155554444', 'AR')).toEqual(['+5491155554444']);
    expect(phones('(305) 555-0123', 'US')).toEqual(['+13055550123']);
    expect(phones('11 98888-7777', 'BR')).toEqual(['+5511988887777']);
  });

  it('rejects a number Excel rounded to scientific notation', () => {
    const parsed = parseLeadImport('phone\n5.49112E+12\n', 'text/csv', 'AR');
    expect(parsed.skipped).toEqual([{ row: 2, reason: 'invalid_phone' }]);
  });

  it('keeps contacts whose photo ends in base64 padding', () => {
    const card = (phone: string, photo: string) =>
      ['BEGIN:VCARD', 'FN:Ana', `TEL:${phone}`, `PHOTO;ENCODING=b;TYPE=JPEG:${photo}`, ' AAAA==', 'END:VCARD'].join('\r\n');
    const vcf = [card('+5491122223333', '/9j/'), card('+5491122224444', '/9j=')].join('\r\n');
    const parsed = parseLeadImport(vcf, 'text/vcard', 'AR');
    expect(parsed.contacts.map((c) => c.phoneE164)).toEqual(['+5491122223333', '+5491122224444']);
    expect(parsed.skipped).toEqual([]);
  });

  it('undoes vCard escapes and quoted-printable names', () => {
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:2.1',
      'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jos=C3=A9 N=C3=BA=C3=B1=',
      '=65z',
      'TEL;CELL:+5491122223333',
      'NOTE:Palermo\\, 2 amb\\nPets',
      'END:VCARD',
    ].join('\r\n');
    expect(parseLeadImport(vcf, 'text/vcard', 'AR').contacts).toEqual([
      { phoneE164: '+5491122223333', name: 'José Núñez', notes: 'Palermo, 2 amb\nPets' },
    ]);
  });
});

describe('decodeImportFile', () => {
  it('reads both UTF-8 and the Windows-1252 CSV Excel saves', () => {
    const buf = (bytes: number[]) => new Uint8Array(bytes).buffer;
    expect(decodeImportFile(buf([0x4a, 0x6f, 0x73, 0xe9]))).toBe('José');
    expect(decodeImportFile(buf([0x4a, 0x6f, 0x73, 0xc3, 0xa9]))).toBe('José');
  });
});

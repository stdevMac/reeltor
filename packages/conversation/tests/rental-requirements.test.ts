import { describe, expect, it } from 'vitest';
import {
  parseRentalRequirements,
  resolveRentalRequirements,
  renderRequisitosBlock,
} from '../src/rental-requirements';

const AGENT_REQS = {
  incomeMultiple: 3,
  acceptedGuarantees: ['garantia_propietaria', 'finaer', 'seguro_caucion'],
  upfrontMonths: 3.5,
  petsAllowed: false,
  otherConditions: 'Contrato mínimo 24 meses.',
};

describe('parseRentalRequirements', () => {
  it('accepts a valid object', () => {
    expect(parseRentalRequirements(AGENT_REQS)).toEqual(AGENT_REQS);
  });
  it('returns null for null/undefined/garbage', () => {
    expect(parseRentalRequirements(null)).toBeNull();
    expect(parseRentalRequirements(undefined)).toBeNull();
    expect(parseRentalRequirements('not an object')).toBeNull();
    expect(parseRentalRequirements({ incomeMultiple: 'three' })).toBeNull();
  });
  it('returns null for an empty object (nothing configured)', () => {
    expect(parseRentalRequirements({})).toBeNull();
  });
});

describe('resolveRentalRequirements', () => {
  it('listing override wins over agent default', () => {
    const listingReqs = { incomeMultiple: 2 };
    const out = resolveRentalRequirements(
      { operationType: 'rent', rentalRequirements: listingReqs },
      AGENT_REQS,
    );
    expect(out).toEqual({ incomeMultiple: 2 }); // whole-object, NOT merged
  });
  it('falls back to agent default when listing has none', () => {
    const out = resolveRentalRequirements(
      { operationType: 'rent', rentalRequirements: null },
      AGENT_REQS,
    );
    expect(out).toEqual(AGENT_REQS);
  });
  it('returns null for sale listings even when configured', () => {
    expect(
      resolveRentalRequirements(
        { operationType: 'sale', rentalRequirements: AGENT_REQS },
        AGENT_REQS,
      ),
    ).toBeNull();
  });
  it('applies to temporary rentals', () => {
    expect(
      resolveRentalRequirements(
        { operationType: 'temporary', rentalRequirements: null },
        AGENT_REQS,
      ),
    ).not.toBeNull();
  });
  it('malformed agent jsonb degrades to null, not a throw', () => {
    expect(
      resolveRentalRequirements(
        { operationType: 'rent', rentalRequirements: null },
        { incomeMultiple: { bogus: true } },
      ),
    ).toBeNull();
  });
});

describe('renderRequisitosBlock', () => {
  it('renders configured fields with human guarantee labels', () => {
    const block = renderRequisitosBlock(AGENT_REQS);
    expect(block).toContain('REQUISITOS DE ALQUILER');
    expect(block).toContain('income requirement: 3x monthly rent');
    expect(block).toContain('garantía propietaria');
    expect(block).toContain('FINAER');
    expect(block).toContain('seguro de caución');
    expect(block).toContain('upfront to move in: 3.5 months of rent');
    expect(block).toContain('pets: not allowed');
    expect(block).toContain('Contrato mínimo 24 meses.');
  });
  it('omits unset fields and renders unknown guarantee keys verbatim', () => {
    const block = renderRequisitosBlock({ acceptedGuarantees: ['recibo de sueldo en blanco'] });
    expect(block).toContain('recibo de sueldo en blanco');
    expect(block).not.toContain('income requirement');
    expect(block).not.toContain('pets');
  });
});

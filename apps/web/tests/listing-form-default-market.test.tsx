// @vitest-environment happy-dom
//
// L1: a market-less agent creating a listing must get the product's
// DEFAULT_MARKET (AR — m²/ARS), NOT a hardcoded US (ft²/USD) form. The bug
// was `_form.tsx`'s `initialMarket = ... ?? 'US'`, which silently mislabeled
// every market-less agent's currency + area unit. AR is the Argentine-first
// fallback codified in `@reeltor/listings/markets` (DEFAULT_MARKET).
//
// We render <ListingForm> with no seed market and no workspaceMarket, then
// assert the controlled market <select> defaults to AR and that AR's profile
// drives the dependent currency (ARS) + area-unit label (m²).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { DEFAULT_MARKET } from '@reeltor/listings/markets';

// The form pulls in heavy, environment-sensitive children (leaflet map,
// next/image photo uploader). Stub them — this test is only about the
// market/currency/area defaults driven by ListingForm itself.
vi.mock('../src/app/[locale]/app/listings/new/_photo-upload', () => ({
  PhotoUpload: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/_amenities-input', () => ({
  AmenitiesInput: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/_location-picker', () => ({
  LocationPicker: () => null,
}));

import { ListingForm } from '../src/app/[locale]/app/listings/_form';

afterEach(() => {
  cleanup();
});

// Minimal FormLabels — only the shape ListingForm reads at render time.
// `m2` is a sentinel so we can assert the area-unit suffix `(m²)` vs `(ft²)`.
const labels = {
  title: 'Title',
  status: 'Status',
  fields: {
    addressFull: 'Address',
    addressPublicPart: 'Public address',
    priceCents: 'Price',
    currency: 'Currency',
    market: 'Market',
    beds: 'Beds',
    baths: 'Baths',
    m2: 'AREA',
    m2Covered: 'Covered area',
    propertyType: 'Type',
    neighborhood: 'Neighborhood',
    parkingSpots: 'Parking',
    floor: 'Floor',
    age: 'Age',
    orientation: 'Orientation',
    disposition: 'Disposition',
    operationType: 'Operation',
    descriptionLong: 'Description',
    notes: 'Notes',
  },
  fees: {},
  perMonth: '/mo',
  perYear: '/yr',
  marketOptions: {},
  locationPicker: {} as never,
  sections: {
    basics: 'Basics',
    details: 'Details',
    moreDetails: 'More details',
    amenities: 'Amenities',
    photos: 'Photos',
    narrative: 'Narrative',
  },
  statusOptions: {
    draft: 'Draft',
    active: 'Active',
    pending: 'Pending',
    sold: 'Sold',
    rented: 'Rented',
    held: 'Held',
  },
  operationTypeOptions: { sale: 'Sale', rent: 'Rent', temporary: 'Temporary' },
  propertyTypeOptions: {
    apartment: 'Apartment',
    house: 'House',
    ph: 'PH',
    land: 'Land',
    office: 'Office',
    commercial: 'Commercial',
    warehouse: 'Warehouse',
  },
  amenityLabels: {},
  amenityAddCustom: 'Add',
  photoUpload: {
    dropHint: 'Drop',
    uploading: 'Uploading',
    remove: 'Remove',
    tooLarge: 'Too large',
    tooMany: 'Too many',
    uploadFailed: 'Upload failed',
  },
  save: 'Save',
  saving: 'Saving',
  cancel: 'Cancel',
};

function renderForm(defaultValues?: Record<string, unknown>) {
  return render(
    <ListingForm
      defaultValues={defaultValues as never}
      action={async () => {}}
      labels={labels as never}
      mode="create"
      cancelHref="/en/app/listings"
    />,
  );
}

describe('ListingForm — market default for a market-less agent (L1)', () => {
  it('defaults the market select to DEFAULT_MARKET (AR), not US', () => {
    const { container } = renderForm();
    const market = container.querySelector<HTMLSelectElement>('select#market');
    expect(market).not.toBeNull();
    expect(market!.value).toBe('AR');
    // Pin to the shared constant so a future DEFAULT_MARKET change can't
    // silently re-diverge the form from the rest of the product.
    expect(market!.value).toBe(DEFAULT_MARKET);
  });

  it('drives the dependent currency default off AR (ARS), not USD', () => {
    const { container } = renderForm();
    const currency =
      container.querySelector<HTMLSelectElement>('select#currency');
    expect(currency).not.toBeNull();
    expect(currency!.value).toBe('ARS');
  });

  it.each(['PEN', 'CHF'])('keeps an imported %s price in its own currency', (code) => {
    const { container } = renderForm({ market: 'US', currency: code, priceCents: 45000000 });
    expect(container.querySelector<HTMLSelectElement>('select#currency')!.value).toBe(code);
  });

  it('asks for the currency of an imported price that has none', () => {
    const { container } = renderForm({ market: 'US', priceCents: 45000000 });
    const currency = container.querySelector<HTMLSelectElement>('select#currency')!;
    expect(currency.value).toBe('');
    expect(currency.checkValidity()).toBe(false);
    fireEvent.change(currency, { target: { value: 'EUR' } });
    expect(currency.checkValidity()).toBe(true);
  });

  it('labels the area field with the AR unit (m²), not ft²', () => {
    const { container } = renderForm();
    // The field label is `${labels.fields.m2} (${areaUnit})` → e.g.
    // "AREA (m²)" for AR vs "AREA (ft²)" for US. Find that label by its
    // input id and assert the unit suffix.
    const labelEl = container.querySelector('label[for="m2"]');
    expect(labelEl).not.toBeNull();
    expect(labelEl?.textContent).toContain('AREA');
    expect(labelEl?.textContent).toContain('(m²)');
    expect(labelEl?.textContent).not.toContain('(ft²)');
  });

  it('updates the default price currency when the agent changes markets', () => {
    const { container } = renderForm();
    const market = container.querySelector<HTMLSelectElement>('select#market');
    const currency =
      container.querySelector<HTMLSelectElement>('select#currency');

    expect(market).not.toBeNull();
    expect(currency).not.toBeNull();
    expect(currency!.value).toBe('ARS');

    fireEvent.change(market!, { target: { value: 'US' } });
    expect(currency!.value).toBe('USD');
    expect(container.querySelector('label[for="m2"]')?.textContent).toContain('(ft²)');

    fireEvent.change(market!, { target: { value: 'UAE' } });
    expect(currency!.value).toBe('AED');

    fireEvent.change(market!, { target: { value: 'ES' } });
    expect(currency!.value).toBe('EUR');

    fireEvent.change(market!, { target: { value: 'UK' } });
    expect(currency!.value).toBe('GBP');
  });

  it('arms the unsaved-changes guard on edit and disarms it on submit', () => {
    const { container } = renderForm();
    const form = container.querySelector('form')!;
    expect(form.dataset.dirty).toBeUndefined();

    fireEvent.change(container.querySelector('input#price')!, { target: { value: '1000' } });
    expect(form.dataset.dirty).toBe('true');

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    fireEvent.submit(form);
    expect(form.dataset.dirty).toBeUndefined();
    const afterSave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterSave);
    expect(afterSave.defaultPrevented).toBe(false);
  });

  it('mirrors the raw price as a grouped figure in the active currency', () => {
    const { container } = renderForm();
    const price = container.querySelector<HTMLInputElement>('input#price')!;
    const priceLabel = () => container.querySelector('label[for="price"]')!.textContent ?? '';

    expect(priceLabel()).not.toMatch(/\d/);

    fireEvent.change(price, { target: { value: '24500000' } });
    // Grouped digits regardless of which separator the locale picks.
    expect(priceLabel().replace(/[.,\u00a0\s]/g, '')).toContain('24500000');
    expect(priceLabel()).toMatch(/24[.,]500[.,]000/);

    fireEvent.change(container.querySelector('select#currency')!, { target: { value: 'USD' } });
    expect(priceLabel()).toMatch(/US\$|USD|\$/);

    fireEvent.change(price, { target: { value: '' } });
    expect(priceLabel()).not.toMatch(/\d/);
  });
});

describe('ListingForm — create-only photo dropzone', () => {
  it('renders the photos section on create', () => {
    const { container } = renderForm();
    expect(container.textContent).toContain('Photos');
  });

  it('omits the photos section on edit when the bag is absent', () => {
    const { container } = render(
      <ListingForm
        action={async () => {}}
        labels={{
          ...labels,
          photoUpload: undefined,
          sections: { ...labels.sections, photos: undefined },
        } as never}
        mode="edit"
        cancelHref="/en/app/listings"
      />,
    );
    expect(container.textContent).not.toContain('Photos');
  });
});

describe('ListingForm: changing the market of a filled form', () => {
  const field = (container: HTMLElement, id: string) =>
    container.querySelector<HTMLInputElement>(`#${id}`)!;

  it('shows the stored area in the new unit and keeps the currency of the price', () => {
    const { container } = renderForm({
      market: 'US', m2: 80, m2Covered: 70, priceCents: 10_000_000, currency: 'USD',
    });
    expect(field(container, 'm2').value).toBe('861');
    fireEvent.change(field(container, 'market'), { target: { value: 'MX' } });
    expect(field(container, 'm2').value).toBe('80');
    expect(field(container, 'm2Covered').value).toBe('70');
    expect(field(container, 'currency').value).toBe('USD');
  });

  it('leaves a typed area as it was typed', () => {
    const { container } = renderForm({ market: 'US', m2: 80 });
    fireEvent.change(field(container, 'm2'), { target: { value: '95' } });
    fireEvent.change(field(container, 'market'), { target: { value: 'MX' } });
    expect(field(container, 'm2').value).toBe('95');
  });
});

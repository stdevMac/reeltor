// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const upload = vi.hoisted(() => ({
  onBusyChange: undefined as ((busy: boolean) => void) | undefined,
}));
vi.mock('../src/app/[locale]/app/listings/new/_photo-upload', () => ({
  PhotoUpload: (props: { onBusyChange?: (busy: boolean) => void }) => {
    upload.onBusyChange = props.onBusyChange;
    return null;
  },
}));
vi.mock('../src/app/[locale]/app/listings/_amenities-input', () => ({
  AmenitiesInput: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/_location-picker', () => ({
  LocationPicker: ({ initialLat }: { initialLat: number | null }) => (
    <input type="hidden" name="lat" value={initialLat ?? ''} readOnly />
  ),
}));

import { ListingForm } from '../src/app/[locale]/app/listings/_form';

afterEach(cleanup);

// Every label the form does not find renders as undefined; only the ones these
// tests query need real copy.
const labels = {
  title: 'Title',
  status: 'Status',
  fields: { floor: 'Floor' },
  fees: {},
  marketOptions: {},
  sections: { moreDetails: 'More details', amenities: 'Amenities', photos: 'Photos' },
  photoUpload: {},
  statusOptions: {},
  operationTypeOptions: {},
  propertyTypeOptions: {},
  amenityLabels: {},
  save: 'Save',
  saving: 'Saving',
  cancel: 'Cancel',
  createAndPublish: 'Create and publish',
  saveAsDraft: 'Save as draft',
} as never;

function renderForm(defaultValues: Record<string, unknown> | null = null) {
  return render(
    <ListingForm
      action={async () => {}}
      mode="create"
      initial={null}
      defaultValues={defaultValues as never}
      cancelHref="/en/app/listings"
      labels={labels}
    />,
  );
}

describe('ListingForm collapsible sections', () => {
  it('still submits what was typed after the section is collapsed again', () => {
    const { container } = renderForm();
    const toggle = screen.getByRole('button', { name: 'More details' });
    expect(container.querySelector('input[name="floor"]')).toBeNull();
    fireEvent.click(toggle);
    fireEvent.change(container.querySelector('input[name="floor"]')!, {
      target: { value: '7B' },
    });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(new FormData(container.querySelector('form')!).get('floor')).toBe('7B');
  });

  it('mounts an imported map pin so creating the listing saves it', () => {
    const { container } = renderForm({ title: 'Flat', lat: -34.58, lng: -58.42 });
    expect(new FormData(container.querySelector('form')!).get('lat')).toBe('-34.58');
  });
});

describe('ListingForm create buttons', () => {
  it('blocks submitting while photos are still uploading', () => {
    renderForm();
    const publish = screen.getByRole('button', {
      name: 'Create and publish',
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    act(() => upload.onBusyChange?.(true));
    expect(publish.disabled).toBe(true);
    act(() => upload.onBusyChange?.(false));
    expect(publish.disabled).toBe(false);
  });
});

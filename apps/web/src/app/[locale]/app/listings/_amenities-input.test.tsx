// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { getMessages } from '@reeltor/i18n';
import { AmenitiesInput } from './_amenities-input';

afterEach(cleanup);

it('lights the button for the agent word and keeps that word', () => {
  const { container } = render(
    <AmenitiesInput
      initial={['Pool', 'BBQ']}
      presetLabels={getMessages('es-AR').listings.amenity}
      addCustomLabel="Agregar"
    />,
  );
  const saved = () => JSON.parse(container.querySelector<HTMLInputElement>('[name=amenities]')!.value);
  expect(screen.getByRole('button', { name: 'Pileta' }).getAttribute('aria-pressed')).toBe('true');
  expect(saved()).toEqual(['Pool', 'BBQ']);
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'Ascensor' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(saved()).toEqual(['Pool', 'BBQ', 'ascensor']);
  fireEvent.change(box, { target: { value: 'Vista al río' } });
  fireEvent.blur(box);
  expect(saved()).toEqual(['Pool', 'BBQ', 'ascensor', 'vista al río']);
  // A chip here would push Save away while it is being clicked.
  expect(screen.queryByRole('button', { name: 'vista al río' })).toBeNull();
  fireEvent.keyDown(box, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'vista al río' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ascensor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pileta' }));
  expect(saved()).toEqual(['BBQ']);
  fireEvent.click(screen.getByRole('button', { name: 'Pileta' }));
  expect(saved()).toEqual(['BBQ', 'pool']);
});

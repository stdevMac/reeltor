// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ExportDataModal, type ExportModalLabels } from './export-data-modal';

const LABELS: ExportModalLabels = {
  triggerCta: 'Export my data',
  title: 'Your data',
  body: 'Download a snapshot.',
  formatLabel: 'Format',
  formatJson: 'JSON',
  formatCsv: 'CSV',

  download: 'Download',
  preparing: 'Preparing...',
  cancel: 'Cancel',
  errorLabel: 'Could not export.',
  downloaded: 'Download started.',
  close: 'Close',
  csvTwoFilesNote: 'CSV exports two files.',
};

afterEach(() => {
  cleanup();
});

describe('ExportDataModal', () => {
  it('closes with Escape when the export dialog is open', () => {
    render(<ExportDataModal labels={LABELS} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export my data' }));
    expect(screen.queryByRole('dialog', { name: 'Your data' })).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Your data' })).toBeNull();
  });

  it('moves focus into the first control when the dialog opens', async () => {
    render(<ExportDataModal labels={LABELS} />);
    const trigger = screen.getByRole('button', { name: 'Export my data' });
    fireEvent.click(trigger);

    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });

    const firstControl = screen.getByRole('radio', { name: /JSON/i });
    expect(document.activeElement).toBe(firstControl);
  });
});

// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { FontStackPicker } from '@/components/settings/font-stack-picker';
import { ReaderStepperTrio } from '@/components/settings/reader-stepper-trio';
import { readReaderPrefsCookie } from '@/lib/reader-prefs';

describe('ReaderStepperTrio + FontStackPicker weight parity', () => {
  beforeEach(() => {
    document.cookie = 'reader-prefs=;path=/;max-age=0';
  });

  it('changes size one pixel at a time and stops at each endpoint', () => {
    render(<ReaderStepperTrio />);
    const decrease = screen.getByRole('button', { name: '글자 −' });
    const increase = screen.getByRole('button', { name: '글자 +' });
    fireEvent.click(decrease);
    expect(screen.getByText('16px')).toBeVisible();
    fireEvent.click(decrease);
    expect(decrease).toBeDisabled();
    for (const size of [16, 17, 18, 19, 20, 21, 22]) {
      fireEvent.click(increase);
      expect(screen.getByText(`${size}px`)).toBeVisible();
      expect(readReaderPrefsCookie().fontSize).toBe(String(size));
    }
    expect(increase).toBeDisabled();
  });

  it('exposes localized font weight controls and syncs MaruBuri weight limits with FontStackPicker', async () => {
    render(
      <div>
        <ReaderStepperTrio />
        <FontStackPicker />
      </div>
    );

    expect(screen.getByRole('button', { name: '보통' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '굵게' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: '아주 굵게' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Pretendard JP/i }));
    expect(await screen.findByRole('button', { name: '아주 굵게' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '아주 굵게' }));
    expect(screen.getByRole('button', { name: '아주 굵게' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: /MaruBuri/i }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '아주 굵게' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '굵게' })).toHaveAttribute('aria-pressed', 'true');
    });
  });
});

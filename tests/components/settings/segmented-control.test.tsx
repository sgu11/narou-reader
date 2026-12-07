// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from '@/components/settings/segmented-control';

describe('SegmentedControl', () => {
  const options = [
    { value: 'compact', label: 'Compact' },
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'wide', label: 'Wide' },
  ] as const;

  it('marks the selected option for assistive technology', () => {
    render(<SegmentedControl options={options} value="comfortable" onChange={() => undefined} />);

    const selected = screen.getByRole('button', { name: 'Comfortable' });
    const unselected = screen.getByRole('button', { name: 'Compact' });

    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(selected).toHaveClass('selection-pill-active');
    expect(unselected).toHaveAttribute('aria-pressed', 'false');
    expect(unselected).not.toHaveClass('selection-pill-active');
  });

  it('calls onChange without submitting parent forms', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
    });

    render(
      <form onSubmit={onSubmit}>
        <SegmentedControl options={options} value="compact" onChange={onChange} />
      </form>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Wide' }));

    expect(onChange).toHaveBeenCalledWith('wide');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('wraps cleanly without breaking individual option labels onto multiple lines', () => {
    const { container } = render(
      <SegmentedControl options={options} value="compact" onChange={() => undefined} />
    );

    const group = container.firstElementChild;
    expect(group).toHaveClass('flex-wrap');
    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveClass('whitespace-nowrap', 'shrink-0');
    }
  });
});

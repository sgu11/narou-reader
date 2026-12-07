// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelPicker } from '@/components/model-picker';

const SAMPLE_MODELS = [
  {
    id: 'deepseek/deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
    contextLength: 128000,
    promptPrice: null,
    completionPrice: null,
  },
  {
    id: 'opencode-go/deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    contextLength: 1000000,
    promptPrice: null,
    completionPrice: null,
  },
];

describe('ModelPicker', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts collapsed when collapsible is true, shows code-label and incompatible badge, and selects cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ models: SAMPLE_MODELS }))
    );
    const onChange = vi.fn();

    render(
      <ModelPicker
        collapsible
        label="워커 모델"
        provider="cpa"
        value="other/missing-model"
        onChange={onChange}
        favorites={['deepseek/deepseek-v4-flash']}
      />
    );

    const trigger = screen.getByRole('button', { name: /워커 모델:/, expanded: false });
    expect(trigger.querySelector('.code-label')).toHaveTextContent('other/missing-model');
    expect(await screen.findByText('제공자 미지원')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument();
    expect(screen.getByText('★ 즐겨찾기')).toBeInTheDocument();
    expect(screen.getByText('128k 컨텍스트')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'v4.1' } });
    fireEvent.click(screen.getByRole('button', { name: /DeepSeek V4\.1 Flash/ }));

    expect(onChange).toHaveBeenCalledWith('opencode-go/deepseek-v4.1-flash');
    await waitFor(() => {
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('renders the list immediately when collapsible is omitted (legacy callers)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ models: SAMPLE_MODELS }))
    );

    render(
      <ModelPicker value="deepseek/deepseek-v4-flash" onChange={() => undefined} favorites={[]} />
    );

    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(await screen.findByText('DeepSeek V4 Flash')).toBeInTheDocument();
  });
});

// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { Download } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';

describe('ui primitives', () => {
  it('renders Button with button type by default', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('uses the semantic danger contrast token in both button variants', () => {
    render(
      <>
        <Button variant="danger">Remove</Button>
        <ConfirmDialog
          open
          onOpenChange={() => {}}
          title="Remove a book?"
          description="Confirm removal."
          confirmLabel="Remove book"
          tone="danger"
          onConfirm={() => {}}
        />
      </>
    );
    expect(screen.getByText('Remove')).toHaveClass('bg-error', 'text-error-contrast');
    expect(screen.getByRole('button', { name: 'Remove book' })).toHaveClass(
      'bg-error',
      'text-error-contrast'
    );
  });

  it('renders IconButton with an accessible label', () => {
    render(<IconButton icon={Download} label="Download episode" />);
    expect(screen.getByRole('button', { name: 'Download episode' })).toBeInTheDocument();
  });
});

'use client';

import { Button } from './Button';
import { useToast } from './Toast';

/** Copies a value to the clipboard and says so. Used for secrets that are shown only once. */
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const toast = useToast();
  return (
    <Button
      small
      variant="secondary"
      onClick={() => {
        navigator.clipboard.writeText(value).then(
          () => toast.success('Copied to clipboard'),
          () => toast.error('Could not copy. Select the text and copy it by hand.'),
        );
      }}
    >
      {label}
    </Button>
  );
}

'use client';

import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';

/** Shown when a dashboard page fails to load (for example the API is unreachable). The shell stays. */
export default function DashboardError({ reset }: { error: Error; reset: () => void }) {
  return (
    <>
      <Alert tone="error">This page could not be loaded. Check your connection and try again.</Alert>
      <div>
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      </div>
    </>
  );
}

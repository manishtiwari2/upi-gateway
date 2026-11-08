import { formatPaise } from '@upi/shared';

export default function HomePage() {
  return (
    <main>
      <h1>UPI Gateway</h1>
      <p>Merchant dashboard coming in Phase 1. Example amount: {formatPaise(49900n)}</p>
    </main>
  );
}

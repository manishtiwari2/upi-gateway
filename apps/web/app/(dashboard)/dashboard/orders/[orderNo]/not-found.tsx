import Link from 'next/link';
import { EmptyState } from '../../../../../components/EmptyState';

export default function OrderNotFound() {
  return (
    <EmptyState title="Order not found" action={<Link href="/dashboard/orders">Back to orders</Link>}>
      It may belong to the other environment. Use the Sandbox / Live switch at the top to look there.
    </EmptyState>
  );
}

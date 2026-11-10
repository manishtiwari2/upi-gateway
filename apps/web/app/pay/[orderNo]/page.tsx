import type { Metadata } from 'next';
import { Checkout } from './checkout';

export const metadata: Metadata = {
  title: 'Pay securely',
  robots: { index: false, follow: false },
};

export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderNo: string }>;
  searchParams: Promise<{ returned?: string }>;
}) {
  const { orderNo } = await params;
  const { returned } = await searchParams;
  // `returned=1` is added by us on the URL the gateway sends the customer back to.
  return <Checkout orderNo={orderNo} returned={returned === '1'} />;
}

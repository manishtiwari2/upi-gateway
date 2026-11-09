import type { Metadata } from 'next';
import { Checkout } from './checkout';

export const metadata: Metadata = {
  title: 'Pay with UPI',
  robots: { index: false, follow: false },
};

export default async function PayPage({ params }: { params: Promise<{ orderNo: string }> }) {
  const { orderNo } = await params;
  return <Checkout orderNo={orderNo} />;
}

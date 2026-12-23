import { redirect } from 'next/navigation';

/** The Inbound Email page moved into Admin › Email (incoming mail section). */
export default function AdminInboundEmailPage() {
  redirect('/admin/email');
}

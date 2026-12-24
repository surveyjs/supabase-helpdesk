import { requireAdmin } from '@/lib/supabase/auth';
import { AdminSidebar } from './AdminSidebar';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdmin();

  return (
    <div className="flex flex-col md:flex-row gap-6 min-h-[calc(100vh-80px)]">
      <AdminSidebar />
      <div className="setup-content flex-1 min-w-0">{children}</div>
    </div>
  );
}

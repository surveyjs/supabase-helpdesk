import { redirect } from 'next/navigation';
import { getProfile, homePathForRole, requireAuth } from '@/lib/supabase/auth';

export default async function HomePage() {
  await requireAuth();
  const profile = await getProfile();
  redirect(homePathForRole(profile?.role));
}

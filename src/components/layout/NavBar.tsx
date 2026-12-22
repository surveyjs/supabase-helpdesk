import Link from 'next/link';
import { getUser, getProfile } from '@/lib/supabase/auth';
import { getUnreadCount } from '@/lib/actions/notifications';
import { NotificationBell } from '@/components/features/notifications/NotificationBell';
import { createServerClient } from '@/lib/supabase/server';
import { getBranding } from '@/lib/branding-server';
import { isPublicTicketBrowsingEnabled } from '@/lib/tickets/public-browsing';
import { MobileMenu } from './MobileMenu';
import { TopNavLinks } from './TopNavLinks';
import { UserMenu } from './UserMenu';

export default async function NavBar() {
  const user = await getUser();
  const profile = user ? await getProfile() : null;
  const unreadCount = user ? await getUnreadCount() : 0;

  // Check KB visibility
  const supabase = await createServerClient();
  const { data: kbSetting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'kb_visible')
    .single();
  const kbVisible = kbSetting?.value === 'true';
  const branding = await getBranding();

  const displayName = profile?.display_name || user?.email || '';
  const isAgent = profile && ['agent', 'admin'].includes(profile.role);
  const isAdmin = profile && profile.role === 'admin';

  // Top-level navigation (desktop bar and mobile menu)
  const navLinks: { href: string; label: string }[] = [];
  // Regular users see "My Tickets" in top nav; agents/admins get it in the user menu instead
  if (user && !isAgent) {
    navLinks.push({ href: '/tickets', label: 'My Tickets' });
    navLinks.push({ href: '/tickets/public', label: 'Public Tickets' });
  }
  // Visitors who aren't signed in browse public tickets when the admin allows it (req 1.5, 16.10).
  if (!user && await isPublicTicketBrowsingEnabled(supabase)) {
    navLinks.push({ href: '/tickets/public', label: 'Public Tickets' });
  }
  if (isAgent) {
    navLinks.push({ href: '/agent', label: 'Dashboard' });
    navLinks.push({ href: '/reports', label: 'Reports' });
    navLinks.push({ href: '/kb/manage', label: 'Manage Articles' });
  }
  if (kbVisible) navLinks.push({ href: '/help', label: 'Help Center' });
  if (isAdmin) navLinks.push({ href: '/admin', label: 'Setup' });

  // Account links (user dropdown on desktop, bottom of the mobile menu)
  const userMenuLinks: { href: string; label: string }[] = [];
  if (isAgent) {
    userMenuLinks.push({ href: '/tickets', label: 'My Tickets' });
    userMenuLinks.push({ href: '/canned-responses', label: 'Canned Responses' });
  }
  userMenuLinks.push({ href: '/profile', label: 'Profile' });
  userMenuLinks.push({ href: '/notification-settings', label: 'Notification Settings' });

  return (
    <nav className="bg-white border-b border-gray-200 px-4 py-3 relative" aria-label="Main navigation">
      <div className="max-w-5xl mx-auto flex items-center justify-between">
        {/* Left side */}
        <div className="flex items-center gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-lg font-semibold text-gray-900 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none rounded"
            data-testid="brand-link"
          >
            {branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- admin-set URL, any host
              <img src={branding.logoUrl} alt="" className="h-7 w-auto max-w-[8rem] object-contain" data-testid="brand-logo" />
            )}
            {branding.productName}
          </Link>
          {/* Desktop links */}
          <TopNavLinks links={navLinks} />
        </div>

        {/* Right side */}
        <div className="flex items-center gap-3">
          {user ? (
            <>
              {/* Notification bell */}
              <NotificationBell initialUnreadCount={unreadCount} userId={user.id} />

              {/* User info with dropdown */}
              <div className="hidden md:flex items-center gap-2">
                <UserMenu
                  displayName={displayName}
                  role={profile?.role ?? null}
                  links={userMenuLinks}
                />
              </div>
            </>
          ) : (
            <a href="/login" className="text-sm text-blue-600 hover:text-blue-800 min-h-[44px] flex items-center focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none rounded px-2">
              Log in
            </a>
          )}

          {/* Mobile menu; logged-out visitors get nav links only */}
          <MobileMenu
            links={navLinks}
            userLinks={user ? userMenuLinks : []}
            displayName={displayName}
            role={profile?.role ?? null}
          />
        </div>
      </div>
    </nav>
  );
}

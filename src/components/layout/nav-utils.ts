export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  if (href === '/tickets' && isActivePath(pathname, '/tickets/public')) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

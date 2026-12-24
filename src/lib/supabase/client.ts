import { createBrowserClient as _createBrowserClient } from '@supabase/ssr';
import type { browserRuntimeConfig } from '@/lib/runtime-config';

type BrowserRuntimeConfig = ReturnType<typeof browserRuntimeConfig>;

declare global {
  interface Window {
    __HELPDESK_CONFIG__?: BrowserRuntimeConfig;
  }
}

export function createBrowserClient() {
  const metadata = document.head.querySelector<HTMLMetaElement>('meta[name="helpdesk-runtime-config"]');
  const config: BrowserRuntimeConfig | undefined = metadata
    ? JSON.parse(metadata.content)
    : window.__HELPDESK_CONFIG__;
  if (!config) throw new Error('HelpDesk runtime config is missing');
  return _createBrowserClient(config.supabaseUrl, config.supabaseAnonKey, {
    cookieOptions: { name: config.authCookieName },
  });
}

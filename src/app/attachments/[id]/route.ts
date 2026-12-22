import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { toBrowserUrl } from '@/lib/runtime-config';

/**
 * Stable redirect endpoint for inline attachments embedded in post bodies.
 *
 * The Markdown editor persists `/attachments/<uuid>` URLs in the post body
 * (instead of expiring signed URLs). This route resolves the attachment id,
 * lets RLS authorise the read, and 302-redirects to a freshly-minted signed
 * URL each request.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return new NextResponse('Not found', { status: 404 });
  }

  const supabase = await createServerClient();

  const { data: { user } } = await supabase.auth.getUser();

  // RLS on `attachments` decides visibility (post visibility, orphan ownership,
  // and soft-deleted rows for agents only). Visitors who are not signed in see
  // the files of public posts while public ticket access is on (migration 017).
  const { data: attachment } = await supabase
    .from('attachments')
    .select('id, storage_path, legacy_blob_id, deleted_at')
    .eq('id', id)
    .single();

  if (!attachment) {
    return user
      ? new NextResponse('Not found', { status: 404 })
      : new NextResponse('Unauthorized', { status: 401 });
  }
  // A deleted file stays gone from post bodies, agents included; only the
  // explicit download link in the Logs tab (?deleted=1) serves it (#119).
  if (attachment.deleted_at && new URL(req.url).searchParams.get('deleted') !== '1') {
    return new NextResponse('Not found', { status: 404 });
  }

  const storagePath = attachment.legacy_blob_id
    ? `migrated/${attachment.legacy_blob_id}`
    : attachment.storage_path;

  if (!storagePath) return new NextResponse('Not found', { status: 404 });

  const { data: signed } = await supabase.storage
    .from('attachments')
    .createSignedUrl(storagePath, 60 * 5); // 5 min — just for the redirect

  if (!signed?.signedUrl) {
    return new NextResponse('Failed to sign URL', { status: 500 });
  }

  // 302 so the browser keeps using /attachments/<id> (cacheable redirect would
  // pin the signed URL beyond its expiry).
  return NextResponse.redirect(toBrowserUrl(signed.signedUrl), { status: 302 });
}

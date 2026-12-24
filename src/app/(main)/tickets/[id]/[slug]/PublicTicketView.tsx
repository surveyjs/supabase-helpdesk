import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createServerClient, createServiceRoleClient } from '@/lib/supabase/server';
import { generateSlug } from '@/lib/utils/slug';
import { renderMarkdown } from '@/lib/utils/markdown';
import { formatRelativeTime } from '@/lib/utils/time';
import { ticketReturnPath } from '@/lib/auth/ticket-return-path';
import { inlineAttachmentIds } from '@/lib/tickets/inline-attachments';
import { isPublicTicketBrowsingEnabled, loginHref } from '@/lib/tickets/public-browsing';
import { AttachmentList } from '@/components/features/attachments/AttachmentList';
import { Badge } from '@/components/ui/Badge';
import { CollapsibleTimeline, CollapsibleComments } from './CollapsibleTimeline';
import { TicketDetailsPanel } from './TicketDetailsPanel';

/**
 * Read-only ticket page for visitors who are not signed in (req 1.5, 16.10).
 *
 * Everything about the ticket is read with the visitor's own (anon) client, so
 * the database decides what they see: nothing while public access is off, and
 * otherwise public tickets with their public, published posts and files
 * (migration 017). Only author display names come from the service role,
 * because profiles stay closed to anon. No realtime, no forms (req 21).
 */
type PublicPost = {
  id: string;
  body: string;
  is_original: boolean;
  created_at: string;
  post_type: string;
  edited_at: string | null;
  parent_post_id: string | null;
  parent_comment_id: string | null;
  author_id: string;
};
type RenderedPost = PublicPost & { htmlBody: string };
type Person = { name: string; isAgent: boolean };

const POST_INLINE_MAX = 4;
const POST_TAIL = 2;

export async function PublicTicketView({ id, slug }: { id: string; slug: string }) {
  const supabase = await createServerClient();
  const login = loginHref(ticketReturnPath(`/tickets/${id}/${slug}`));

  if (!(await isPublicTicketBrowsingEnabled(supabase))) redirect(login);

  const { data: ticket } = await supabase
    .from('tickets')
    .select(`
      id, title, status, created_at, updated_at, duplicate_of_id, merged_into_id, creator_id,
      category:categories(name)
    `)
    .eq('id', id)
    .maybeSingle();

  // A private ticket (or none at all): the visitor may be its owner, so ask
  // them to sign in rather than saying it doesn't exist.
  if (!ticket) redirect(login);

  const correctSlug = generateSlug(ticket.title);
  if (slug !== correctSlug) redirect(`/tickets/${ticket.id}/${correctSlug}`);
  const ticketLogin = loginHref(`/tickets/${ticket.id}/${correctSlug}`);
  const category = Array.isArray(ticket.category) ? ticket.category[0] : ticket.category;

  // Follow a merge chain only through tickets this visitor can see.
  let mergeDestination: { id: number; href: string } | null = null;
  if (ticket.merged_into_id) {
    const visited = new Set<number>([ticket.id]);
    let destinationId: number | null = ticket.merged_into_id;
    while (destinationId !== null && !visited.has(destinationId)) {
      visited.add(destinationId);
      const { data: destination } = await supabase
        .from('tickets')
        .select('id, title, merged_into_id')
        .eq('id', destinationId)
        .maybeSingle();
      if (!destination) break;
      if (!destination.merged_into_id) {
        mergeDestination = { id: destination.id, href: `/tickets/${destination.id}/${generateSlug(destination.title)}` };
        break;
      }
      destinationId = destination.merged_into_id;
    }
  }

  const { data: postRows } = await supabase
    .from('posts')
    .select('id, body, is_original, created_at, post_type, edited_at, parent_post_id, parent_comment_id, author_id')
    .eq('ticket_id', ticket.id)
    .order('created_at', { ascending: true });
  const posts: RenderedPost[] = await Promise.all(
    ((postRows ?? []) as PublicPost[]).map(async (post) => ({
      ...post,
      htmlBody: await renderMarkdown(post.body, { blockRemoteImages: true }),
    })),
  );

  // Names (and whether the author is staff) for the people on this page only.
  const svc = createServiceRoleClient();
  const personIds = [...new Set([ticket.creator_id, ...posts.map((p) => p.author_id)])];
  const [{ data: people }, { data: thresholdRow }] = await Promise.all([
    svc.from('profiles').select('id, display_name, role').in('id', personIds),
    svc.from('app_settings').select('value').eq('key', 'visible_comments_threshold').maybeSingle(),
  ]);
  const personById = new Map<string, Person>(
    (people ?? []).map((p) => [
      p.id as string,
      { name: (p.display_name as string | null) ?? 'Unknown', isAgent: p.role === 'agent' || p.role === 'admin' },
    ]),
  );
  const person = (userId: string): Person => personById.get(userId) ?? { name: 'Unknown', isAgent: false };
  const visibleCommentsThreshold = parseInt(thresholdRow?.value ?? '3', 10) || 3;

  // Same two-level thread as the signed-in page: comments of comments hang
  // under the post they ultimately reply to.
  const postById = new Map(posts.map((p) => [p.id, p] as const));
  const commentsByPost = new Map<string, RenderedPost[]>();
  for (const p of posts) {
    if (p.post_type !== 'comment') continue;
    let parentPostId = p.parent_post_id ?? undefined;
    const visited = new Set<string>();
    let cursor = !parentPostId && p.parent_comment_id ? postById.get(p.parent_comment_id) : undefined;
    while (cursor && !parentPostId && visited.size < 64 && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (cursor.parent_post_id && postById.has(cursor.parent_post_id)) {
        parentPostId = cursor.parent_post_id;
        break;
      }
      cursor = cursor.parent_comment_id ? postById.get(cursor.parent_comment_id) : undefined;
    }
    if (parentPostId) commentsByPost.set(parentPostId, [...(commentsByPost.get(parentPostId) ?? []), p]);
  }

  const originalPost = posts.find((p) => p.is_original);
  const replies = posts.filter(
    (p) => !p.is_original && !p.parent_post_id && !p.parent_comment_id && p.post_type !== 'comment',
  );
  const thread = originalPost ? [originalPost, ...replies] : replies;
  const collapse = thread.length > POST_INLINE_MAX;
  const leading = collapse ? thread.slice(0, 1) : thread;
  const hidden = collapse ? thread.slice(1, thread.length - POST_TAIL) : [];
  const tail = collapse ? thread.slice(thread.length - POST_TAIL) : [];

  const creator = person(ticket.creator_id);
  const canJoin = !ticket.merged_into_id && !ticket.duplicate_of_id;

  function postCard(post: RenderedPost) {
    const author = person(post.author_id);
    return (
      <article className="rounded-lg border p-4 bg-white border-gray-200">
        <header className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-gray-900">
            <span>{author.name}</span>
            {post.is_original && <span className="ml-2 text-xs text-gray-500">(Original post)</span>}
            {post.edited_at && <span className="ml-2 text-xs text-gray-500">(edited)</span>}
          </span>
          <time dateTime={post.created_at} title={new Date(post.created_at).toLocaleString()} className="text-xs text-gray-500">
            {formatRelativeTime(post.created_at)}
          </time>
        </header>
        <div
          className="prose prose-sm max-w-none break-words [&_a]:wrap-anywhere"
          dangerouslySetInnerHTML={{ __html: post.htmlBody }}
        />
        <AttachmentList postId={post.id} canDelete={false} inlineIds={inlineAttachmentIds(post.htmlBody)} />
      </article>
    );
  }

  function threadItem(post: RenderedPost) {
    const author = person(post.author_id);
    const initials = (author.name.match(/\b\w/g) ?? []).slice(0, 2).join('').toUpperCase() || '?';
    const comments = commentsByPost.get(post.id) ?? [];
    const hiddenComments = comments.length > visibleCommentsThreshold
      ? comments.slice(0, comments.length - visibleCommentsThreshold)
      : [];
    const shownComments = comments.slice(hiddenComments.length);
    const comment = (c: RenderedPost) => (
      <div key={c.id} data-testid={`post-${c.id}`} data-post-kind="comment">{postCard(c)}</div>
    );
    return (
      <li key={post.id} className="relative list-none" data-testid={`post-${post.id}`} data-post-kind="post">
        <div className="flex gap-3">
          <div className="shrink-0 flex flex-col items-center">
            <span
              aria-hidden="true"
              className={`w-10 h-10 rounded-full flex items-center justify-center text-xs font-semibold ${
                author.isAgent ? 'bg-blue-100 text-blue-700' : 'bg-teal-100 text-teal-700'
              }`}
            >
              {initials}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            {postCard(post)}
            {comments.length > 0 && (
              <div className="mt-2 ml-2 pl-3 sm:ml-5 sm:pl-4 border-l-2 border-gray-100 space-y-2" data-comments-rail="true">
                {hiddenComments.length > 0 && (
                  <CollapsibleComments hiddenCount={hiddenComments.length}>
                    {hiddenComments.map(comment)}
                  </CollapsibleComments>
                )}
                {shownComments.map(comment)}
              </div>
            )}
          </div>
        </div>
      </li>
    );
  }

  return (
    <div className="relative left-1/2 right-1/2 w-screen -translate-x-1/2 px-6" data-testid="public-ticket-view">
      {ticket.duplicate_of_id && (
        <div className="mb-4 p-3 rounded bg-yellow-50 border border-yellow-200 text-yellow-800 text-sm" data-testid="duplicate-banner">
          This ticket has been marked as a duplicate of{' '}
          <Link href={`/tickets/${ticket.duplicate_of_id}/redirect`} className="text-blue-600 hover:text-blue-800 font-medium">
            #{ticket.duplicate_of_id}
          </Link>
          .
        </div>
      )}

      {ticket.merged_into_id && (
        <div className="mb-4 p-4 rounded bg-blue-50 border border-blue-200 text-blue-800 text-sm" data-testid="merge-banner">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <p>
              {mergeDestination
                ? <>This ticket was merged into ticket <strong>#{mergeDestination.id}</strong>.</>
                : 'This ticket was merged with another support request.'}
            </p>
            {mergeDestination && (
              <Link
                href={mergeDestination.href}
                className="inline-flex w-full justify-center rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 sm:w-auto sm:shrink-0"
              >
                Continue the conversation
              </Link>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="w-full flex-1 min-w-0" data-testid="ticket-main-content">
          <div className="mb-4">
            <h1 className="text-2xl font-semibold text-gray-900 break-words">{ticket.title}</h1>
            <div className="flex flex-wrap items-center gap-x-2 mt-1 text-sm text-gray-500">
              <time title={new Date(ticket.created_at).toLocaleString()}>{formatRelativeTime(ticket.created_at)}</time>
              <span>·</span>
              <span>{creator.name}</span>
            </div>
          </div>

          <ul className="list-none p-0 m-0 space-y-4">
            {leading.map(threadItem)}
            {hidden.length > 0 && (
              <CollapsibleTimeline hiddenCount={hidden.length}>{hidden.map(threadItem)}</CollapsibleTimeline>
            )}
            {tail.map(threadItem)}
          </ul>

          {canJoin && (
            <p className="mt-8 border-t border-gray-200 pt-6 text-sm text-gray-600" data-testid="public-ticket-login">
              <Link href={ticketLogin} className="font-medium text-blue-600 hover:text-blue-800">
                Log in
              </Link>{' '}
              to reply or follow this ticket.
            </p>
          )}
        </div>

        <TicketDetailsPanel>
          <div className="bg-white rounded-lg border border-gray-200 p-4 mb-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-gray-500">Status</dt>
              <dd>
                <Badge variant="status" value={ticket.merged_into_id ? 'merged' : ticket.status} />
              </dd>
              {category?.name && (
                <>
                  <dt className="text-gray-500">Product</dt>
                  <dd className="text-gray-900">{category.name}</dd>
                </>
              )}
              <dt className="text-gray-500">Owner</dt>
              <dd className="text-gray-900" data-testid="ticket-owner">{creator.name}</dd>
              <dt className="text-gray-500">Created</dt>
              <dd className="text-gray-900" title={new Date(ticket.created_at).toLocaleString()}>
                {formatRelativeTime(ticket.created_at)}
              </dd>
              <dt className="text-gray-500">Updated</dt>
              <dd className="text-gray-900" title={new Date(ticket.updated_at).toLocaleString()}>
                {formatRelativeTime(ticket.updated_at)}
              </dd>
            </dl>
          </div>
        </TicketDetailsPanel>
      </div>
    </div>
  );
}

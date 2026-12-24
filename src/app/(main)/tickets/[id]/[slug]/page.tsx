import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { createServerClient } from '@/lib/supabase/server';
import { getUser } from '@/lib/supabase/auth';
import { generateSlug } from '@/lib/utils/slug';
import { renderMarkdown } from '@/lib/utils/markdown';
import { formatRelativeTime } from '@/lib/utils/time';
import { DisplayName } from '@/components/features/users/DisplayName';
import { MainReplyToggle } from './MainReplyToggle';
import { EditablePost } from './EditablePost';
import { PrivacyCheckbox } from './PrivacyCheckbox';
import { EditableTitle } from './EditableTitle';
import { ReplyToggle } from './ReplyToggle';
import { NoteForm } from './NoteForm';
import { CollapsibleTimeline, CollapsibleComments } from './CollapsibleTimeline';
import { AttachmentList } from '@/components/features/attachments/AttachmentList';
import { restoreAttachment } from '@/lib/actions/attachments';
import { RealtimeTicketUpdates } from '@/components/features/tickets/RealtimeTicketUpdates';
import {
  deletePost,
  publishDraft,
  getFollowers,
} from '@/lib/actions/tickets';
import { requestCsatToken } from '@/lib/actions/csat';
import { getCsatRating } from '@/lib/utils/csat';
import { getSlaStatus, type SlaTimer, type SlaIndicatorStatus } from '@/lib/utils/sla';
import { removeDuplicateLink } from '@/lib/actions/duplicate';
import { DeleteTicketButton } from './DeleteTicketButton';
import { AiTicketSummary } from './AiTicketSummary';
import { GenerateKbArticleButton } from './GenerateKbArticleButton';
import { TicketTabs } from './TicketTabs';
import { MarkAsDuplicateForm } from './MarkAsDuplicateForm';
import { CloneTicketButton } from './CloneTicketButton';
import { CloneCommentButton } from './CloneCommentButton';
import { TicketSidebarSurvey } from './TicketSidebarSurvey';
import { TicketSaveStatus } from './TicketSaveStatus';
import { TicketSubscriptionForm } from './TicketSubscriptionForm';
import { TicketTagChips } from './TicketTagChips';
import { ActivityLogItem } from './ActivityLogItem';
import { buildActivityDescriptor, isActivityVisibleToNonAgent } from '@/lib/tickets/activity-log';
import {
  parseTicketDetailAgentTemplate,
  parseTicketDetailUserTemplate,
} from '@/lib/constants/survey-ui-config';
import { computeTicketDetailFieldPolicy } from '@/lib/tickets/ticket-detail-policy';
import { LICENSE_STATUS_FIELD, ticketLicenseStatus } from '@/lib/tickets/license';
import {
  applyTemplatePolicy,
  hasVisibleQuestion,
  injectTemplateChoices,
  applyAgentSidebarLayout,
} from '@/lib/tickets/apply-template-policy';
import { inlineAttachmentIds } from '@/lib/tickets/inline-attachments';
import { POST_ACTION_CLASS } from './post-action-class';
import { formatUserFieldValue, loadUserFields } from '@/lib/users/user-fields';
import { TicketShortcuts } from './TicketShortcuts';
import { SHORTCUTS_SETTING_KEY, SHORTCUT_ACTIONS, resolveShortcuts } from '@/lib/shortcuts';
import { convertPostKind } from '@/lib/actions/agent';
import { ChangeOwnerControl } from './ChangeOwnerControl';
import { TicketDetailsPanel } from './TicketDetailsPanel';
import { PublicTicketView } from './PublicTicketView';
import {
  injectCustomFieldsPanel,
  canViewCustomField,
  type CustomFieldDef,
} from '@/lib/tickets/custom-fields-template';

const SLA_DOT_COLORS: Record<SlaIndicatorStatus, string> = {
  on_track: 'bg-green-500',
  approaching: 'bg-yellow-500',
  breached: 'bg-red-500',
  met: 'bg-green-500',
  no_sla: 'bg-gray-300',
};

function SlaStatusDot({ status }: { status: SlaIndicatorStatus }) {
  return (
    <span
      className={`inline-block w-2.5 h-2.5 rounded-full ${SLA_DOT_COLORS[status]}`}
      title={status.replace('_', ' ')}
      data-testid={`sla-dot-${status}`}
    />
  );
}

function formatMinutesAsHours(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export default async function TicketDetailPage({
  params,
}: {
  params: Promise<{ id: string; slug: string }>;
}) {
  const { id, slug } = await params;
  const viewer = await getUser();
  // Visitors who are not signed in get a read-only page, if public access is
  // allowed and the ticket is public; otherwise they are sent to log in.
  if (!viewer) return <PublicTicketView id={id} slug={slug} />;
  const user = viewer;
  const supabase = await createServerClient();

  // Fetch ticket
  const { data: ticket } = await supabase
    .from('tickets')
    .select(`
      id, title, slug, status, urgency, severity, is_private,
      created_at, updated_at, duplicate_of_id, merged_into_id,
      creator_id, assigned_agent_id, type_id, category_id, custom_fields,
      source_article_id,
      creator:profiles!tickets_creator_id_fkey(id, display_name, team_id, tier_expires_at, tier:subscription_tiers(display_name)),
      category:categories(is_private)
    `)
    .eq('id', id)
    .single();

  if (!ticket) notFound();

  // Extract FK relations (Supabase returns arrays for embedded selects)
  const creator = Array.isArray(ticket.creator) ? ticket.creator[0] : ticket.creator;
  const ticketCategory = Array.isArray(ticket.category) ? ticket.category[0] : ticket.category;
  // Tickets in a private category are always private (#142).
  const inPrivateCategory = ticketCategory?.is_private === true;

  // Slug redirect
  const correctSlug = generateSlug(ticket.title);
  if (slug !== correctSlug) {
    redirect(`/tickets/${ticket.id}/${correctSlug}`);
  }

  // Get creator's team name if they have one
  let teamName: string | null = null;
  if (creator?.team_id) {
    const { data: team } = await supabase
      .from('teams')
      .select('name')
      .eq('id', creator.team_id)
      .single();
    teamName = team?.name ?? null;
  }

  // Fetch posts (include notes/drafts/comments for agents)
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_blocked, tier_expires_at, tier:subscription_tiers(key)')
    .eq('id', user.id)
    .single();

  const isAgent = profile?.role === 'agent' || profile?.role === 'admin';
  let mergeDestination: { id: number; href: string } | null = null;
  if (!isAgent && ticket.merged_into_id) {
    // Use the viewer's session for each hop so private destinations stay private.
    const visited = new Set([ticket.id]);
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
        mergeDestination = {
          id: destination.id,
          href: `/tickets/${destination.id}/${generateSlug(destination.title)}`,
        };
        break;
      }
      destinationId = destination.merged_into_id;
    }
  }
  const viewerTier = Array.isArray(profile?.tier) ? profile?.tier[0] : profile?.tier;
  const nowIso = new Date().toISOString();
  const tierExpired = !!profile?.tier_expires_at && profile.tier_expires_at < nowIso;
  const viewerTierKey = !tierExpired ? (viewerTier?.key ?? null) : null;

  // Backward-compatible: editor_view_mode may not exist before migration 021 is applied,
  // and the height columns may not exist before migration 027.
  let editorViewMode: 'both' | 'preview' | 'editor' = 'both';
  let editorMinHeightPx: number | undefined;
  let editorMaxHeightPx: number | undefined;
  const { data: editorPref } = await supabase
    .from('profiles')
    .select('editor_view_mode, editor_min_height_px, editor_max_height_px')
    .eq('id', user.id)
    .maybeSingle();
  const pref = (editorPref as {
    editor_view_mode?: string;
    editor_min_height_px?: number | null;
    editor_max_height_px?: number | null;
  } | null);
  if (pref?.editor_view_mode === 'both' || pref?.editor_view_mode === 'preview' || pref?.editor_view_mode === 'editor') {
    editorViewMode = pref.editor_view_mode;
  }
  if (typeof pref?.editor_min_height_px === 'number') {
    editorMinHeightPx = pref.editor_min_height_px;
  }
  if (typeof pref?.editor_max_height_px === 'number') {
    editorMaxHeightPx = pref.editor_max_height_px;
  }
  if (editorMinHeightPx === undefined || editorMaxHeightPx === undefined) {
    // Older DB schema (no height columns yet): fall back to view-mode-only select.
    const { data: legacyPref } = await supabase
      .from('profiles')
      .select('editor_view_mode')
      .eq('id', user.id)
      .maybeSingle();
    const legacy = (legacyPref as { editor_view_mode?: string } | null)?.editor_view_mode;
    if (legacy === 'both' || legacy === 'preview' || legacy === 'editor') {
      editorViewMode = legacy;
    }
  }

  // Keep ticket detail editors actionable on first render: preview-only mode hides editing toolbox.
  const ticketDetailEditorViewMode: 'both' | 'preview' | 'editor' =
    editorViewMode === 'preview' ? 'both' : editorViewMode;

  // Tier capability checks for ticket creator
  const isCreator = user.id === ticket.creator_id;
  const tierCaps = {
    change_visibility: false,
    set_severity: false,
    change_status: false,
    change_type: false,
    add_remove_tags: false,
  };
  if (isCreator && !isAgent) {
    const capNames = Object.keys(tierCaps) as (keyof typeof tierCaps)[];
    const results = await Promise.all(
      capNames.map((cap) => supabase.rpc('user_has_tier_capability', { capability: cap }))
    );
    capNames.forEach((cap, i) => {
      tierCaps[cap] = results[i].data === true;
    });
  }
  const hasAnyTierCap = Object.values(tierCaps).some(Boolean);

  const { data: posts } = await supabase
    .from('posts')
    .select(`
      id, body, is_original, created_at, post_type, is_private, is_draft, edited_at,
      parent_post_id, parent_comment_id,
      author:profiles!posts_author_id_fkey(id, display_name, role)
    `)
    .eq('ticket_id', ticket.id)
    .order('created_at', { ascending: true });

  // Fetch activity log
  const { data: activityLog } = await supabase
    .from('activity_log')
    .select('id, action, details, created_at, actor:profiles!activity_log_actor_id_fkey(id, display_name)')
    .eq('ticket_id', ticket.id)
    .order('created_at', { ascending: false });

  // Fetch timeline thresholds and AI settings in a single batch
  const { data: allSettings } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', [
      'visible_comments_threshold',
      'ai_suggested_reply_enabled',
      'ai_ticket_summary_enabled',
      'ai_ticket_summary_min_posts',
      'ai_generate_kb_article_enabled',
      'survey_ticket_detail_agent_template',
      'survey_ticket_detail_user_template',
      SHORTCUTS_SETTING_KEY,
    ]);

  const settingsMap = new Map(allSettings?.map((s) => [s.key, s.value]) ?? []);

  const aiSuggestedReplyEnabled = settingsMap.get('ai_suggested_reply_enabled') === 'true';
  const aiTicketSummaryEnabled = settingsMap.get('ai_ticket_summary_enabled') === 'true';
  const aiTicketSummaryMinPosts = parseInt(settingsMap.get('ai_ticket_summary_min_posts') ?? '10', 10) || 10;
  const aiGenerateKbArticleEnabled = settingsMap.get('ai_generate_kb_article_enabled') === 'true';

  const visibleCommentsThreshold = parseInt(settingsMap.get('visible_comments_threshold') ?? '3', 10) || 3;
  const detailAgentTemplate = parseTicketDetailAgentTemplate(settingsMap.get('survey_ticket_detail_agent_template'));
  const detailUserTemplate = parseTicketDetailUserTemplate(settingsMap.get('survey_ticket_detail_user_template'));
  const agentShortcuts = resolveShortcuts(settingsMap.get(SHORTCUTS_SETTING_KEY));

  // Check if user can reply (non-agents cannot reply to duplicates)
  const canReply = isAgent || !ticket.duplicate_of_id;
  const canEditTitle = isAgent || ticket.creator_id === user.id;

  // Render markdown for all visible posts
  const allPosts = posts ?? [];
  const renderedPosts = await Promise.all(
    allPosts.map(async (post) => ({
      ...post,
      htmlBody: await renderMarkdown(post.body, { blockRemoteImages: true }),
    })),
  );

  // Organize posts: original, root posts, comments by parent
  const originalPost = renderedPosts.find((p) => p.is_original);

  // Separate notes from non-notes for tab separation
  const notePosts = renderedPosts.filter((p) => p.post_type === 'note');
  const nonNotePosts = renderedPosts.filter((p) => p.post_type !== 'note');
  const noteCount = notePosts.length;

  const rootPosts = nonNotePosts.filter(
    (p) => !p.is_original && !p.parent_post_id && !p.parent_comment_id && p.post_type !== 'comment',
  );

  // Flatten comment hierarchy: re-parent any comment-of-comment to its
  // grandparent post so the redesigned thread has exactly two levels
  // (post → comment). Render-only flatten, no schema change.
  const postById = new Map(renderedPosts.map((p) => [p.id, p] as const));
  const commentsByParentPost = new Map<string, typeof renderedPosts>();

  for (const p of renderedPosts) {
    if (p.post_type !== 'comment') continue;
    let parentPostId = p.parent_post_id ?? undefined;
    if (!parentPostId && p.parent_comment_id) {
      // Walk up through comment chain to find a parent post.
      // Visited set + depth cap guard against pathological cycles.
      const visited = new Set<string>();
      let cursor: (typeof renderedPosts)[number] | undefined = postById.get(p.parent_comment_id);
      let depth = 0;
      while (cursor && !parentPostId && depth < 64 && !visited.has(cursor.id)) {
        visited.add(cursor.id);
        depth++;
        if (cursor.parent_post_id && postById.has(cursor.parent_post_id)) {
          parentPostId = cursor.parent_post_id;
          break;
        }
        cursor = cursor.parent_comment_id ? postById.get(cursor.parent_comment_id) : undefined;
      }
    }
    if (parentPostId) {
      const arr = commentsByParentPost.get(parentPostId) ?? [];
      arr.push(p);
      commentsByParentPost.set(parentPostId, arr);
    }
  }
  // Posts that someone other than the viewer replied to, at any depth. The
  // viewer can't delete those even when they wrote them: deleting a post
  // deletes its replies (#141; the posts_delete policy checks the same).
  const repliedByOthers = new Set<string>();
  for (const p of renderedPosts) {
    const replyAuthor = Array.isArray(p.author) ? p.author[0] : p.author;
    if (replyAuthor?.id === user.id) continue;
    const pending = [p.parent_post_id, p.parent_comment_id];
    while (pending.length > 0) {
      const ancestorId = pending.pop();
      if (!ancestorId || repliedByOthers.has(ancestorId)) continue;
      repliedByOthers.add(ancestorId);
      const ancestor = postById.get(ancestorId);
      if (ancestor) pending.push(ancestor.parent_post_id, ancestor.parent_comment_id);
    }
  }

  // Stable order: by created_at ascending within a post
  for (const [k, arr] of commentsByParentPost) {
    arr.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    commentsByParentPost.set(k, arr);
  }

  // Separate activity log entries visible to this viewer. Agents see all;
  // non-agents are filtered by isActivityVisibleToNonAgent (fails closed for
  // body-snippet entries — see its docstring).
  // Changes to agent-only custom fields are agent-only too (#103).
  const agentOnlyFieldNames = new Set<string>();
  if (!isAgent) {
    const { data: agentOnlyRows } = await supabase
      .from('custom_fields')
      .select('name')
      .eq('applies_to', 'ticket')
      .eq('agent_only', true);
    for (const r of agentOnlyRows ?? []) agentOnlyFieldNames.add(String(r.name));
  }
  const visibleActivityEntries = (activityLog ?? []).filter(
    (a) => isAgent || isActivityVisibleToNonAgent(
      a.action,
      a.details as Record<string, unknown> | null,
      agentOnlyFieldNames,
    ),
  );

  // #119: deleted files are kept. For agents, the newest "deleted file" entry
  // of each file that is still deleted gets Download and Restore.
  const restorableLogEntryIds = new Map<string, string>(); // log entry id -> attachment id
  if (isAgent) {
    const latestDeleteEntry = new Map<string, string>(); // attachment id -> log entry id
    for (const a of visibleActivityEntries) {
      const attId = (a.details as Record<string, unknown> | null)?.attachment_id;
      if (a.action === 'file_deleted' && typeof attId === 'string' && !latestDeleteEntry.has(attId)) {
        latestDeleteEntry.set(attId, a.id);
      }
    }
    if (latestDeleteEntry.size > 0) {
      const { data: stillDeleted } = await supabase
        .from('attachments')
        .select('id')
        .in('id', [...latestDeleteEntry.keys()])
        .not('deleted_at', 'is', null);
      for (const row of stillDeleted ?? []) {
        restorableLogEntryIds.set(latestDeleteEntry.get(row.id)!, row.id);
      }
    }
  }

  // Thread items: original post (if any) first, then root reply posts sorted by date.
  type ThreadItem = { kind: 'post'; data: (typeof renderedPosts)[number] };
  const replyItems: ThreadItem[] = rootPosts
    .slice()
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    .map((p) => ({ kind: 'post' as const, data: p }));
  const threadItems: ThreadItem[] = originalPost
    ? [{ kind: 'post' as const, data: originalPost }, ...replyItems]
    : replyItems;

  // Fold pattern: when more than POST_INLINE_MAX items, keep the first item
  // (the original post / earliest reply) plus the last POST_TAIL items inline,
  // and hide the middle behind a single timeline collapse node.
  const POST_INLINE_MAX = 4;
  const POST_TAIL = 2;
  const shouldCollapse = threadItems.length > POST_INLINE_MAX;
  let leadingItems: ThreadItem[] = threadItems;
  let hiddenItems: ThreadItem[] = [];
  let tailItems: ThreadItem[] = [];
  if (shouldCollapse) {
    leadingItems = threadItems.slice(0, 1);
    tailItems = threadItems.slice(threadItems.length - POST_TAIL);
    hiddenItems = threadItems.slice(1, threadItems.length - POST_TAIL);
  }

  const hiddenPostCount = hiddenItems.length;

  // Keep old type alias for renderTimelineItems compatibility
  type TimelineItem = ThreadItem;

  function formatTime(dateStr: string) {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return 'just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return d.toLocaleDateString();
  }

  function formatDateTimeWithRelative(dateStr: string) {
    const d = new Date(dateStr);
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString()} (${formatRelativeTime(dateStr)})`;
  }

  // Label lookups for resolving FK ids in activity-log payloads (issue #74).
  const activityLabelLookups = {
    typeName: (id: string) => typeNameById.get(id),
    categoryName: (id: string) => categoryNameById.get(id),
    agentName: (id: string) => agentNameById.get(id),
    tagName: (id: string) => tagNameById.get(id),
  };

  function renderPostCard(
    post: (typeof renderedPosts)[number],
    context: 'thread' | 'comment' | 'note' = 'thread',
  ) {
    const author = Array.isArray(post.author) ? post.author[0] : post.author;
    const authorName = author?.display_name ?? 'Unknown';
    const isCurrentUser = author?.id === user.id;
    const isNote = post.post_type === 'note';
    const isDraft = post.is_draft;
    const isOriginal = post.is_original;
    const authorRole = (author && 'role' in author ? (author as { role?: string }).role : undefined) ?? '';
    const authorIsAgent = authorRole === 'agent' || authorRole === 'admin';

    // Permission checks
    // Editing the original post is allowed for the ticket creator (its author)
    // and any agent. All other posts/comments follow the standard rules.
    const canEditPost = (
      isCurrentUser
      || (isAgent && post.post_type !== 'note')
      || (isAgent && post.post_type === 'note' && isCurrentUser)
    );
    const canDeletePost = !isOriginal && (
      (isAgent && post.post_type !== 'note')
      || (isAgent && post.post_type === 'note' && isCurrentUser)
      || (profile?.role === 'admin' && post.post_type === 'note')
      // Authors delete their own reply or comment until someone else replies (#141).
      || (isCurrentUser && !isNote && !isDraft && !repliedByOthers.has(post.id))
    );
    const canTogglePrivacy = isAgent && !isOriginal && !isNote;
    const canReplyToPost = canReply && !isDraft && !isNote && context === 'thread';
    const canClone = isAgent && !isOriginal && !isNote && !isDraft && !ticket!.merged_into_id;
    const canPublishDraft = isDraft && isCurrentUser;
    // #106: agents restructure a thread by turning answers into comments and back.
    const canConvert = isAgent && !isOriginal && !isNote && !isDraft && !ticket!.merged_into_id
      && (context === 'thread' || context === 'comment');
    const hasActions = canDeletePost || canTogglePrivacy || canClone || canPublishDraft || canConvert;
    // Files the body already shows (inline image or link) get no full row in
    // the attachment list. Read from the rendered HTML, so ids that only appear
    // inside code spans/blocks don't count.
    const inlineIds = inlineAttachmentIds(post.htmlBody);

    const bgClass = isNote
      ? 'bg-amber-50 border-amber-200'
      : isDraft
        ? 'bg-white border-dashed border-gray-400'
        : 'bg-white border-gray-200';

    const initials =
      (authorName.match(/\b\w/g) ?? []).slice(0, 2).join('').toUpperCase() || '?';
    const avatarTone = isNote
      ? 'bg-amber-100 text-amber-700'
      : authorIsAgent
        ? 'bg-blue-100 text-blue-700'
        : 'bg-teal-100 text-teal-700';

    // Comments on this post (only relevant for top-level thread posts)
    const postComments = context === 'thread' ? (commentsByParentPost.get(post.id) ?? []) : [];
    const visibleCommentCount = visibleCommentsThreshold;
    const shouldCollapseComments = postComments.length > visibleCommentCount;
    const hiddenComments = shouldCollapseComments ? postComments.slice(0, postComments.length - visibleCommentCount) : [];
    const shownComments = shouldCollapseComments ? postComments.slice(postComments.length - visibleCommentCount) : postComments;

    const card = (
      <article className={`rounded-lg border p-4 ${bgClass}`}>
        <header className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-gray-900">
            <DisplayName
              userId={author?.id ?? ticket!.creator_id}
              displayName={authorName}
              isCurrentUserAgent={isAgent}
            />
            {isOriginal && (
              <span className="ml-2 text-xs text-gray-500">(Original post)</span>
            )}
            {isNote && (
              <span className="ml-2 text-xs text-amber-600 font-medium">(Internal note)</span>
            )}
            {isDraft && (
              <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-600">
                Draft
              </span>
            )}
            {post.is_private && !isNote && (
              <span data-testid="private-badge" className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-600">
                Private
              </span>
            )}
            {post.edited_at && (
              <span className="ml-2 text-xs text-gray-500">(edited)</span>
            )}
          </span>
          <time dateTime={post.created_at} className="text-xs text-gray-500">
            {formatTime(post.created_at)}
          </time>
        </header>

        <EditablePost
          postId={post.id}
          htmlBody={post.htmlBody}
          rawBody={post.body}
          canEdit={canEditPost}
          editorViewMode={ticketDetailEditorViewMode}
          editorMinHeightPx={editorMinHeightPx}
          editorMaxHeightPx={editorMaxHeightPx}
          actions={hasActions ? (
            <>
              {canDeletePost && (
                <form action={deletePost} className="inline">
                  <input type="hidden" name="post_id" value={post.id} />
                  <button
                    type="submit"
                    className={`${POST_ACTION_CLASS} hover:text-red-600`}
                    data-testid="delete-post-btn"
                  >
                    Delete
                  </button>
                </form>
              )}
              {canTogglePrivacy && (
                <PrivacyCheckbox postId={post.id} isPrivate={post.is_private} />
              )}
              {canClone && <CloneCommentButton postId={post.id} />}
              {canConvert && (
                <form action={convertPostKind} className="inline">
                  <input type="hidden" name="post_id" value={post.id} />
                  <input type="hidden" name="to" value={context === 'thread' ? 'comment' : 'post'} />
                  <button
                    type="submit"
                    className={`${POST_ACTION_CLASS} hover:text-gray-900`}
                    data-testid="convert-post-btn"
                  >
                    {context === 'thread' ? 'Convert to comment' : 'Convert to answer'}
                  </button>
                </form>
              )}
              {canPublishDraft && (
                <form action={publishDraft} className="inline">
                  <input type="hidden" name="post_id" value={post.id} />
                  <button
                    type="submit"
                    className={`${POST_ACTION_CLASS} text-green-600 hover:text-green-800 font-medium`}
                    data-testid="publish-draft-btn"
                  >
                    Publish
                  </button>
                </form>
              )}
            </>
          ) : undefined}
          attachments={
            // Deleting a file is part of editing the post (#118): only those
            // who may edit it get Delete, and only while it is in edit mode.
            <AttachmentList
              postId={post.id}
              canDelete={canEditPost}
              inlineIds={inlineIds}
            />
          }
        />
      </article>
    );

    if (context === 'comment') {
      return (
        <div
          key={post.id}
          data-testid={`post-${post.id}`}
          data-post-kind="comment"
        >
          {card}
        </div>
      );
    }

    if (context === 'note') {
      return (
        <div key={post.id} data-testid={`post-${post.id}`} data-post-kind="note">
          {card}
        </div>
      );
    }

    // context === 'thread'
    return (
      <li
        key={post.id}
        className="relative list-none"
        data-testid={`post-${post.id}`}
        data-post-kind="post"
      >
        <div className="flex gap-3">
          <div className="shrink-0 flex flex-col items-center">
            <span
              aria-hidden="true"
              className={`w-10 h-10 rounded-full flex items-center justify-center text-xs font-semibold ${avatarTone}`}
            >
              {initials}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            {card}

            {(postComments.length > 0 || canReplyToPost) && (
              <div
                className="mt-2 ml-2 pl-3 sm:ml-5 sm:pl-4 border-l-2 border-gray-100 space-y-2"
                data-comments-rail="true"
              >
                {shouldCollapseComments && (
                  <CollapsibleComments hiddenCount={hiddenComments.length}>
                    {hiddenComments.map((c) => renderPostCard(c, 'comment'))}
                  </CollapsibleComments>
                )}
                {shownComments.map((c) => renderPostCard(c, 'comment'))}
                {canReplyToPost && (
                  <div className="pt-1">
                    <ReplyToggle
                      parentPostId={post.id}
                      editorViewMode={ticketDetailEditorViewMode}
                      editorMinHeightPx={editorMinHeightPx}
                      editorMaxHeightPx={editorMaxHeightPx}
                      commentCount={postComments.length}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </li>
    );
  }

  function renderActivityEntry(entry: NonNullable<typeof activityLog>[number]) {
    const actor = Array.isArray(entry.actor) ? entry.actor[0] : entry.actor;
    const desc = buildActivityDescriptor(
      entry.action,
      entry.details as Record<string, unknown> | null,
      actor?.display_name ?? 'Unknown',
      activityLabelLookups,
    );
    const restoreId = restorableLogEntryIds.get(entry.id);
    return (
      <ActivityLogItem
        key={entry.id}
        id={entry.id}
        actorName={desc.actorName}
        createdAt={entry.created_at}
        field={desc.field}
        oldValue={desc.oldValue}
        newValue={desc.newValue}
        message={desc.message}
        note={desc.note}
        oldCopyText={desc.oldCopyText}
        newCopyText={desc.newCopyText}
        messageCopyText={desc.messageCopyText}
        actions={restoreId ? (
          <span className="inline-flex items-center gap-2" data-testid="deleted-file-actions">
            <a
              href={`/attachments/${restoreId}?deleted=1`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:text-blue-800 underline"
              data-testid="deleted-file-download"
            >
              Download
            </a>
            <form action={restoreAttachment} className="inline">
              <input type="hidden" name="attachment_id" value={restoreId} />
              <button
                type="submit"
                className="text-blue-600 hover:text-blue-800 underline"
                data-testid="restore-attachment-btn"
              >
                Restore
              </button>
            </form>
          </span>
        ) : undefined}
      />
    );
  }

  function renderTimelineItems(items: TimelineItem[]) {
    return items.map((item) => renderPostCard(item.data, 'thread'));
  }

  // Fetch agent-specific data only if agent
  let allTypes: { id: string; name: string }[] = [];
  let allCategories: { id: string; name: string }[] = [];
  let allAgents: { id: string; display_name: string | null; email: string }[] = [];
  let allTags: { id: string; name: string; color: string }[] = [];
  if (isAgent || hasAnyTierCap) {
    const [typesRes, catsRes, agentsRes, tagsRes] = await Promise.all([
      supabase.from('ticket_types').select('id, name').order('name'),
      supabase.from('categories').select('id, name').order('name'),
      supabase
        .from('profiles')
        .select('id, display_name, email')
        .in('role', ['agent', 'admin'])
        .order('display_name'),
      supabase.from('tags').select('id, name, color').order('name'),
    ]);
    allTypes = typesRes.data ?? [];
    allCategories = catsRes.data ?? [];
    allAgents = agentsRes.data ?? [];
    allTags = tagsRes.data ?? [];
  }

  // Resolve FK ids in activity-log payloads to human-readable labels for the
  // Logs tab old->new comparison (issue #74). Agents/tier users already loaded
  // the full reference lists above; other viewers (e.g. the ticket creator)
  // would otherwise see "Unknown" placeholders, so fetch name-only lookups for
  // them too. All four reference tables are world-readable to authenticated
  // users (RLS: ticket_types/categories/tags/profiles SELECT USING (true)).
  let labelTypes = allTypes.map((t) => ({ id: t.id, name: t.name }));
  let labelCategories = allCategories.map((c) => ({ id: c.id, name: c.name }));
  let labelAgents = allAgents.map((a) => ({ id: a.id, name: a.display_name ?? a.email }));
  let labelTags = allTags.map((t) => ({ id: t.id, name: t.name }));
  if (!isAgent && !hasAnyTierCap) {
    const [typesRes, catsRes, agentsRes, tagsRes] = await Promise.all([
      supabase.from('ticket_types').select('id, name'),
      supabase.from('categories').select('id, name'),
      supabase.from('profiles').select('id, display_name, email').in('role', ['agent', 'admin']),
      supabase.from('tags').select('id, name'),
    ]);
    labelTypes = typesRes.data ?? [];
    labelCategories = catsRes.data ?? [];
    labelAgents = (agentsRes.data ?? []).map((a) => ({ id: a.id, name: a.display_name ?? a.email }));
    labelTags = tagsRes.data ?? [];
  }
  const typeNameById = new Map(labelTypes.map((t) => [t.id, t.name] as const));
  const categoryNameById = new Map(labelCategories.map((c) => [c.id, c.name] as const));
  const agentNameById = new Map(labelAgents.map((a) => [a.id, a.name] as const));
  const tagNameById = new Map(labelTags.map((t) => [t.id, t.name] as const));

  // Fetch ticket tags
  const { data: ticketTagRows } = await supabase
    .from('ticket_tags')
    .select('tag_id, tags(id, name, color)')
    .eq('ticket_id', ticket.id);

  const ticketTags = (ticketTagRows ?? []).map((row) => {
    const tag = Array.isArray(row.tags) ? row.tags[0] : row.tags;
    return tag as { id: string; name: string; color: string };
  }).filter(Boolean);


  // Fetch custom fields definitions and ticket custom field values
  const { data: customFieldDefsRaw } = await supabase
    .from('custom_fields')
    .select('*')
    .eq('applies_to', 'ticket')
    .order('display_order');

  const customFieldDefs: CustomFieldDef[] = (customFieldDefsRaw ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    field_type: row.field_type as CustomFieldDef['field_type'],
    is_required: !!row.is_required,
    options: Array.isArray(row.options) ? (row.options as string[]) : null,
    default_value: row.default_value == null ? null : String(row.default_value),
    display_order: typeof row.display_order === 'number' ? row.display_order : 0,
    agent_only: !!row.agent_only,
    show_on_create: row.show_on_create !== false,
  }));

  const ticketCustomFields = (ticket.custom_fields ?? {}) as Record<string, unknown>;
  const ownerFields = isAgent ? await loadUserFields(supabase, ticket.creator_id, { staff: true }) : [];
  const ownerLicenseField = ownerFields.find((field) => field.name === LICENSE_STATUS_FIELD);
  const ownerLicenseValue = ownerLicenseField && formatUserFieldValue(ownerLicenseField, ownerLicenseField.value);
  const ownerTier = Array.isArray(creator?.tier) ? creator.tier[0] : creator?.tier;
  const ownerTierActive = ownerTier && (!creator?.tier_expires_at || Date.parse(creator.tier_expires_at) > Date.parse(nowIso));
  const ownerLicenseStatus = ownerLicenseValue && ownerLicenseValue !== '—'
    ? ownerLicenseValue
    : (ownerTierActive ? ownerTier.display_name : null) ?? ticketLicenseStatus(ticketCustomFields);
  const isOwner = ticket.creator_id === user.id;

  // Fetch CSAT rating
  const csatRating = await getCsatRating(ticket.id);
  const isRegularUser = profile?.role === 'user';
  const canRate = isOwner && isRegularUser && ticket.status === 'closed';

  // Fetch SLA timer (agents only)
  let slaStatus: Awaited<ReturnType<typeof getSlaStatus>> | null = null;
  if (isAgent) {
    const { data: slaTimer } = await supabase
      .from('sla_timers')
      .select('*')
      .eq('ticket_id', ticket.id)
      .single();
    if (slaTimer) {
      slaStatus = await getSlaStatus(slaTimer as SlaTimer);
    }
  }

  const creatorName = creator?.display_name ?? `User #${ticket.creator_id}`;

  // Fetch source article if present (for agents)
  let sourceArticle: { id: number; title: string; slug: string; category_name: string | null } | null = null;
  if (isAgent && ticket.source_article_id) {
    const { data: art } = await supabase
      .from('kb_articles')
      .select('id, title, slug, category:kb_categories(name)')
      .eq('id', ticket.source_article_id)
      .single();
    if (art) {
      const artCat = Array.isArray(art.category) ? art.category[0] : art.category;
      sourceArticle = { id: art.id, title: art.title, slug: art.slug, category_name: artCat?.name ?? null };
    }
  }

  // Fetch user notes for the ticket creator (agents only)
  let creatorNoteCount = 0;
  let creatorNotes: { id: string; body: string; created_at: string; edited_at: string | null; author: { display_name: string | null } | null }[] = [];
  if (isAgent) {
    const { count } = await supabase
      .from('user_notes')
      .select('id', { count: 'exact', head: true })
      .eq('target_user_id', ticket.creator_id);
    creatorNoteCount = count ?? 0;
    if (creatorNoteCount > 0) {
      const { data: noteRows } = await supabase
        .from('user_notes')
        .select('id, body, created_at, edited_at, author:profiles!user_notes_author_id_fkey(display_name)')
        .eq('target_user_id', ticket.creator_id)
        .order('created_at', { ascending: false });
      creatorNotes = (noteRows ?? []).map((n) => ({
        ...n,
        author: Array.isArray(n.author) ? n.author[0] : n.author,
      }));
    }
  }

  // Fetch follow status and followers list
  const { data: followRow } = await supabase
    .from('ticket_followers')
    .select('user_id')
    .eq('ticket_id', ticket.id)
    .eq('user_id', user.id)
    .maybeSingle();

  const isFollowing = !!followRow;
  const isTicketOwner = ticket.creator_id === user.id;
  const isBlocked = !!profile?.is_blocked;

  let followers: { user_id: string; display_name: string; created_at: string }[] = [];
  if (isAgent) {
    followers = await getFollowers(ticket.id);
  }

  // Build SurveyJS sidebar template via template-policy pipeline.
  const detailTemplateWrapper = isAgent ? detailAgentTemplate : detailUserTemplate;
  const detailFieldPolicy = computeTicketDetailFieldPolicy({
    isAgent,
    isMerged: !!ticket.merged_into_id,
    isOwner,
    isBlocked,
    inPrivateCategory,
    hasTypes: allTypes.length > 0,
    hasTags: allTags.length > 0,
    tierKey: viewerTierKey,
    tierCaps,
    tierRules: detailUserTemplate.tierControlRules,
    customFieldNames: customFieldDefs.map((d) => d.name),
    agentOnlyCustomFieldNames: customFieldDefs.filter((d) => d.agent_only).map((d) => d.name),
  });

  const templateWithCustomFields = detailTemplateWrapper.autoGenerateCustomFields
    ? injectCustomFieldsPanel(detailTemplateWrapper.template, customFieldDefs)
    : detailTemplateWrapper.template;

  const trimmedTemplate = applyTemplatePolicy(
    templateWithCustomFields,
    detailFieldPolicy,
  );

  if (isAgent) applyAgentSidebarLayout(trimmedTemplate);

  const showSubscriptionForm = hasVisibleQuestion(trimmedTemplate, 'is_following');
  const surveyTemplate = showSubscriptionForm
    ? applyTemplatePolicy(trimmedTemplate, { is_following: { visible: false, editable: false } })
    : trimmedTemplate;

  const sidebarTemplateJson = injectTemplateChoices(surveyTemplate, {
    type_id: [
      { value: '', text: 'None' },
      ...allTypes.map((t) => ({ value: t.id, text: t.name })),
    ],
    category_id: [
      { value: '', text: 'None' },
      ...allCategories.map((c) => ({ value: c.id, text: c.name })),
    ],
    assigned_agent_id: [
      { value: '', text: 'Unassigned' },
      ...allAgents.map((a) => ({
        value: a.id,
        text: a.display_name ?? a.email,
      })),
    ],
    tag_ids: allTags.map((t) => ({ value: t.id, text: t.name })),
  });

  const sidebarTemplateInitial: Record<string, unknown> = {
    status: ticket.status as string,
    urgency: ticket.urgency as string,
    severity: ticket.severity as string,
    type_id: (ticket.type_id ?? '') as string,
    category_id: (ticket.category_id ?? '') as string,
    assigned_agent_id: (ticket.assigned_agent_id ?? '') as string,
    is_private: !!ticket.is_private,
    is_following: isFollowing,
    tag_ids: ticketTags.map((t) => t.id),
  };
  for (const def of customFieldDefs) {
    // Agent-only values never reach a customer's browser (#103).
    if (!canViewCustomField(def, isAgent)) continue;
    const v = ticketCustomFields[def.name];
    if (v !== undefined) {
      sidebarTemplateInitial[`custom_fields.${def.name}`] = v;
    }
  }

  // Closed tickets can't be deleted: hide the row instead of showing a disabled button.
  const showDeleteRow =
    profile?.role === 'admin' && !ticket.merged_into_id && ticket.status !== 'closed';
  const actionTicket = {
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    contact: creatorName,
    isPrivate: ticket.is_private,
  };
  const showTicketActions = isAgent && !ticket.merged_into_id && !ticket.duplicate_of_id;
  const showKbArticleRow =
    isAgent && ticket.status === 'closed' && aiGenerateKbArticleEnabled && !ticket.merged_into_id;
  // Sidebar detail groups: each <section> and its <dl> are subgrids of one
  // two-column grid, so terms line up across groups.
  const GROUP_SECTION = 'col-span-2 grid grid-cols-subgrid gap-y-1';
  const GROUP_HEADING = 'col-span-2 text-xs font-semibold uppercase tracking-wide text-gray-500';
  const GROUP_LIST = 'col-span-2 grid grid-cols-subgrid gap-y-1';
  // Agents/admins see (and edit) tags in the sidebar Tags question. Everyone
  // else, and agents whose final template has no visible Tags question, gets
  // the read-only chip list.
  const showTagChips = !isAgent || !hasVisibleQuestion(sidebarTemplateJson, 'tag_ids');
  const tagColors = Object.fromEntries(
    [...ticketTags, ...allTags].map((t) => [t.id, t.color] as const),
  );

  const hasAnySidebarSurveyField = Object.entries(detailFieldPolicy).some(
    ([name, policy]) => policy.visible && (!showSubscriptionForm || name !== 'is_following'),
  );

  const ticketHeader = (
    <div className="mb-4">
      <EditableTitle ticketId={ticket.id} title={ticket.title} canEdit={canEditTitle} />
      <div className="flex flex-wrap items-center gap-x-2 mt-1 text-sm text-gray-500">
        <time title={new Date(ticket.created_at).toLocaleString()}>{formatRelativeTime(ticket.created_at)}</time>
        <span>·</span>
        <span>
          <DisplayName
            userId={ticket.creator_id}
            displayName={creatorName}
            isCurrentUserAgent={isAgent}
          />
        </span>
      </div>
    </div>
  );

  return (
    <div className="relative left-1/2 right-1/2 w-screen -translate-x-1/2 px-6">
      {/* Duplicate banner */}
      {ticket.duplicate_of_id && (
        <div className="mb-4 p-3 rounded bg-yellow-50 border border-yellow-200 text-yellow-800 text-sm" data-testid="duplicate-banner">
          This ticket has been marked as a duplicate of{' '}
          <Link
            href={`/tickets/${ticket.duplicate_of_id}/redirect`}
            className="text-blue-600 hover:text-blue-800 font-medium"
          >
            #{ticket.duplicate_of_id}
          </Link>
          .
          {isAgent && (
            <form action={removeDuplicateLink} className="inline ml-2">
              <input type="hidden" name="ticket_id" value={ticket.id} />
              <button
                type="submit"
                className="rounded border border-gray-300 bg-white px-2 py-1 text-xs text-gray-700 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                data-testid="remove-duplicate-link-btn"
              >
                Remove duplicate link
              </button>
            </form>
          )}
        </div>
      )}

      {/* Merge banner */}
      {ticket.merged_into_id && (
        <div className="mb-4 p-4 rounded bg-blue-50 border border-blue-200 text-blue-800 text-sm" data-testid="merge-banner">
          {isAgent ? (
            <>
              This ticket has been merged into{' '}
              <Link
                href={`/tickets/${ticket.merged_into_id}/redirect`}
                className="text-blue-600 hover:text-blue-800 font-medium"
              >
                #{ticket.merged_into_id}
              </Link>
              . All posts have been moved. Please continue the conversation there.
            </>
          ) : (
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
          )}
        </div>
      )}

      {/* Two-column layout: fluid content + 400px information panel */}
      <div className="flex flex-col lg:flex-row gap-6">
        <div className="w-full flex-1 min-w-0" data-testid="ticket-main-content">
          {ticketHeader}
          <TicketTabs
            threadContent={
              <div className="space-y-4">
                <ul className="list-none p-0 m-0 space-y-4">
                  {renderTimelineItems(leadingItems)}
                  {hiddenPostCount > 0 && (
                    <CollapsibleTimeline hiddenCount={hiddenPostCount}>
                      {renderTimelineItems(hiddenItems)}
                    </CollapsibleTimeline>
                  )}
                  {renderTimelineItems(tailItems)}
                </ul>
                {canReply && !ticket.merged_into_id && (
                  <div className="mt-8 border-t border-gray-200 pt-6">
                    <MainReplyToggle
                      ticketId={ticket.id}
                      isAgent={isAgent}
                      editorViewMode={ticketDetailEditorViewMode}
                      editorMinHeightPx={editorMinHeightPx}
                      editorMaxHeightPx={editorMaxHeightPx}
                      aiSuggestedReplyEnabled={aiSuggestedReplyEnabled}
                      willReopen={!isAgent && (ticket.status === 'closed' || ticket.status === 'pending')}
                    />
                  </div>
                )}
              </div>
            }
            notesContent={isAgent ? (
              <div className="space-y-4">
                {notePosts.length > 0 ? (
                  notePosts.map((note) => renderPostCard(note, 'note'))
                ) : (
                  <p className="text-sm text-gray-500 italic">No internal notes yet.</p>
                )}
                {!ticket.merged_into_id && (
                  <NoteForm ticketId={ticket.id} editorViewMode={ticketDetailEditorViewMode} editorMinHeightPx={editorMinHeightPx} editorMaxHeightPx={editorMaxHeightPx} />
                )}
              </div>
            ) : undefined}
            logsContent={visibleActivityEntries.length > 0 ? (
              <div className="space-y-1">
                {visibleActivityEntries.map((entry) => renderActivityEntry(entry))}
              </div>
            ) : undefined}
            noteCount={isAgent ? noteCount : undefined}
            logCount={visibleActivityEntries.length}
          />
        </div>

        <TicketDetailsPanel>
          <div className="bg-white rounded-lg border border-gray-200 p-4 mb-4">
            {/* Autosave status (issue #77) */}
            {hasAnySidebarSurveyField && (
              <div className="mb-3 flex items-center justify-end gap-2 has-[span:empty]:mb-0">
                <TicketSaveStatus ticketId={ticket.id} />
              </div>
            )}

            {ticket.merged_into_id && (
              <p className="mb-3 text-xs text-gray-500 italic">Read-only</p>
            )}

            {/* Editable info via SurveyJS template (per-tier configurable) */}
            {hasAnySidebarSurveyField && (
              <div className="mb-3">
                <TicketSidebarSurvey
                  ticketId={ticket.id}
                  templateJson={sidebarTemplateJson}
                  initial={sidebarTemplateInitial}
                  allowSelfAssignment={isAgent && !ticket.merged_into_id}
                  tagColors={tagColors}
                />
              </div>
            )}

            {showSubscriptionForm && (
              <div className="mb-3 border-y border-gray-200 py-3">
                <TicketSubscriptionForm ticketId={ticket.id} isFollowing={isFollowing} />
              </div>
            )}

            {/* Read-only / non-editable info (fields not represented in the survey
                template), one labelled group per topic. */}
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-3 text-sm">
              <section aria-labelledby="ticket-sidebar-people" className={GROUP_SECTION}>
                <h3 id="ticket-sidebar-people" className={GROUP_HEADING}>People</h3>
                <dl className={GROUP_LIST}>
                  <dt className="text-gray-500">Owner</dt>
                  <dd className="text-gray-900" data-testid="ticket-owner">
                    <DisplayName
                      userId={ticket.creator_id}
                      displayName={creatorName}
                      isCurrentUserAgent={isAgent}
                    />
                    {teamName && (
                      <span className="ml-1 text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded-full">
                        {teamName}
                      </span>
                    )}
                    {isAgent && !ticket.merged_into_id && <ChangeOwnerControl ticketId={ticket.id} />}
                  </dd>
                  {isAgent && (ownerLicenseStatus || ownerLicenseField) && (
                    <>
                      <dt className="text-gray-500">{LICENSE_STATUS_FIELD}</dt>
                      <dd className="text-gray-900" data-testid="ticket-owner-license-status">{ownerLicenseStatus ?? '—'}</dd>
                    </>
                  )}
                  {/* The owner's other user fields (#103), for agents */}
                  {ownerFields.filter((field) => field.name !== LICENSE_STATUS_FIELD).map((f) => (
                    <div key={f.id} className="contents" data-testid={`owner-field-${f.name}`}>
                      <dt className="text-gray-500">{f.name}</dt>
                      <dd className="text-gray-900">{formatUserFieldValue(f, f.value)}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <section aria-labelledby="ticket-sidebar-dates" className={GROUP_SECTION}>
                <h3 id="ticket-sidebar-dates" className={GROUP_HEADING}>Dates</h3>
                <dl className={GROUP_LIST}>
                  <dt className="text-gray-500">Created</dt>
                  <dd className="text-gray-900" title={new Date(ticket.created_at).toLocaleString()}>
                    {formatDateTimeWithRelative(ticket.created_at)}
                  </dd>
                  <dt className="text-gray-500">Updated</dt>
                  <dd className="text-gray-900" title={new Date(ticket.updated_at).toLocaleString()}>
                    {formatDateTimeWithRelative(ticket.updated_at)}
                  </dd>
                </dl>
              </section>

              {(sourceArticle || showKbArticleRow) && (
                <section aria-labelledby="ticket-sidebar-source" className={GROUP_SECTION}>
                  <h3 id="ticket-sidebar-source" className={GROUP_HEADING}>Source</h3>
                  <dl className={GROUP_LIST}>
                    {sourceArticle && (
                      <>
                        <dt className="text-gray-500">From article</dt>
                        <dd data-testid="source-article">
                          <Link
                            href={`/help/${sourceArticle.id}/${sourceArticle.category_name ? generateSlug(sourceArticle.category_name) : 'uncategorized'}/${sourceArticle.slug}`}
                            className="text-blue-600 hover:text-blue-800 text-xs"
                          >
                            {sourceArticle.title}
                          </Link>
                        </dd>
                      </>
                    )}
                    {showKbArticleRow && (
                      <>
                        <dt className="text-gray-500">KB Article</dt>
                        <dd>
                          <GenerateKbArticleButton ticketId={ticket.id} />
                        </dd>
                      </>
                    )}
                  </dl>
                </section>
              )}

              {(showTicketActions || showDeleteRow) && (
                <section aria-labelledby="ticket-sidebar-actions" className={`${GROUP_SECTION} border-t border-gray-200 pt-3`}>
                  <h3 id="ticket-sidebar-actions" className={GROUP_HEADING}>Actions</h3>
                  <div className="col-span-2 flex flex-col gap-2">
                    {showTicketActions && (
                      <>
                        <MarkAsDuplicateForm ticket={actionTicket} />
                        <CloneTicketButton ticketId={ticket.id} />
                      </>
                    )}
                    {showDeleteRow && <DeleteTicketButton ticketId={ticket.id} />}
                  </div>
                </section>
              )}
            </div>

            {/* SLA Indicators (agents only) */}
            {isAgent && (
              <div className="mt-3 border-t border-gray-200 pt-3" data-testid="sla-indicators">
                <h3 className="text-xs font-medium text-gray-500 mb-1">SLA</h3>
                {slaStatus ? (
                  <div className="space-y-1 text-xs">
                    <div className="flex items-center gap-1.5">
                      <SlaStatusDot status={slaStatus.firstResponse.status} />
                      <span className="text-gray-500">Response:</span>
                      {slaStatus.firstResponse.status === 'met' ? (
                        <span className="text-green-700">Met · {formatMinutesAsHours(slaStatus.firstResponse.elapsedMinutes)}</span>
                      ) : slaStatus.firstResponse.status === 'breached' && slaStatus.firstResponse.completedAt ? (
                        <span className="text-red-700">Breached · {formatMinutesAsHours(slaStatus.firstResponse.elapsedMinutes)}/{formatMinutesAsHours(slaStatus.firstResponse.targetMinutes)}</span>
                      ) : (
                        <span>{formatMinutesAsHours(slaStatus.firstResponse.elapsedMinutes)}/{formatMinutesAsHours(slaStatus.firstResponse.targetMinutes)} ({slaStatus.firstResponse.percentage}%)</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <SlaStatusDot status={slaStatus.resolution.status} />
                      <span className="text-gray-500">Resolution:</span>
                      {slaStatus.resolution.status === 'met' ? (
                        <span className="text-green-700">Met · {formatMinutesAsHours(slaStatus.resolution.elapsedMinutes)}</span>
                      ) : slaStatus.resolution.status === 'breached' && slaStatus.resolution.completedAt ? (
                        <span className="text-red-700">Breached · {formatMinutesAsHours(slaStatus.resolution.elapsedMinutes)}/{formatMinutesAsHours(slaStatus.resolution.targetMinutes)}</span>
                      ) : (
                        <span>{formatMinutesAsHours(slaStatus.resolution.elapsedMinutes)}/{formatMinutesAsHours(slaStatus.resolution.targetMinutes)} ({slaStatus.resolution.percentage}%)</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-gray-400">No SLA</p>
                )}
              </div>
            )}

            {/* CSAT Rating display */}
            {(csatRating || canRate) && (
              <div className="mt-3 border-t border-gray-200 pt-3" data-testid="csat-section">
                <h3 className="text-xs font-medium text-gray-500 mb-1">CSAT</h3>
                {csatRating ? (
                  <div>
                    <div className="flex items-center gap-1" data-testid="csat-rating-display">
                      <span className="text-sm">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <span key={star} className={star <= csatRating.rating ? 'text-yellow-400' : 'text-gray-300'}>★</span>
                        ))}
                      </span>
                      <span className="text-xs text-gray-700">{csatRating.rating}/5</span>
                    </div>
                    {csatRating.comment && (
                      <details className="text-xs text-gray-600 mt-1">
                        <summary className="cursor-pointer text-blue-600 hover:text-blue-800">Comment</summary>
                        <p className="mt-1 pl-2 border-l-2 border-gray-200">{csatRating.comment}</p>
                      </details>
                    )}
                    {isOwner && isRegularUser && (
                      <form action={async () => { 'use server'; await requestCsatToken(ticket.id); }}>
                        <button type="submit" className="mt-1 text-xs text-blue-600 hover:text-blue-800" data-testid="update-rating-link">Update</button>
                      </form>
                    )}
                  </div>
                ) : canRate ? (
                  <form action={async () => { 'use server'; await requestCsatToken(ticket.id); }}>
                    <button type="submit" className="text-xs text-blue-600 hover:text-blue-800" data-testid="rate-ticket-link">Rate this ticket</button>
                  </form>
                ) : null}
              </div>
            )}

            {/* Tags (chip list shown next to the SurveyJS tagbox so colors stay visible).
                Lives as a client component so the chips update live when the tagbox
                writes back via TicketSidebarSurvey. */}
            {showTagChips && (
              <TicketTagChips
                ticketId={ticket.id}
                initialTagIds={ticketTags.map((t) => t.id)}
                tagsById={Object.fromEntries(
                  [...ticketTags, ...allTags].map((t) => [t.id, t]),
                )}
              />
            )}

            {(isTicketOwner || (isAgent && followers.length > 0)) && (
              <div className="mt-3 space-y-2 border-t border-gray-200 pt-3" data-testid="follow-section">
                {isTicketOwner && <p className="text-xs text-gray-500">Following (owner)</p>}
                {isAgent && followers.length > 0 && (
                  <section aria-labelledby="ticket-sidebar-followers" className="space-y-1">
                    <h3 id="ticket-sidebar-followers" className={GROUP_HEADING}>Followers</h3>
                    <ul className="space-y-1 text-sm">
                      {followers.map((follower) => (
                        <li key={follower.user_id} className="break-words">
                          <DisplayName
                            userId={follower.user_id}
                            displayName={follower.display_name}
                            isCurrentUserAgent={isAgent}
                          />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}

            {/* Custom fields are now rendered inside the SurveyJS sidebar as
                auto-generated `custom_fields.<name>` questions appended to the
                template (see `customFieldDefs` / `injectCustomFieldsPanel`
                above). The legacy inline form has been removed. */}

          </div>

          {/* User Notes (agents only, when creator has notes) */}
          {isAgent && creatorNoteCount > 0 && (
            <details className="bg-white rounded-lg border border-gray-200 p-4 mb-4" data-testid="user-notes-tab">
              <summary className="cursor-pointer text-sm font-semibold text-gray-700 uppercase tracking-wider">
                User Notes
                <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-600">
                  {creatorNoteCount}
                </span>
              </summary>
              <div className="mt-4">
                <Link
                  href={`/agent/users/${ticket.creator_id}`}
                  className="text-sm text-blue-600 hover:text-blue-800 mb-3 inline-block"
                >
                  Open profile →
                </Link>
                <div className="space-y-3">
                  {creatorNotes.map((note) => (
                    <div key={note.id} className="border border-gray-200 rounded p-3 text-sm">
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-medium text-gray-900">
                          {note.author?.display_name ?? 'Unknown'}
                        </span>
                        <span className="text-xs text-gray-500">
                          {new Date(note.created_at).toLocaleDateString()}
                          {note.edited_at && ' (edited)'}
                        </span>
                      </div>
                      <p className="text-gray-700 whitespace-pre-wrap">{note.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            </details>
          )}

          {/* AI Summary panel (agents only) */}
          {isAgent && aiTicketSummaryEnabled && allPosts.length >= aiTicketSummaryMinPosts && (
            <div className="mb-4">
              <AiTicketSummary ticketId={ticket.id} />
            </div>
          )}

          {/* Agent ticket information (bottom) */}
          {isAgent && !ticket.merged_into_id && (
            <div className="bg-white rounded-lg border border-gray-200 p-4 mb-4" data-testid="agent-info-under-ticket-info">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-gray-500">User notes</dt>
                <dd className="text-gray-900">{creatorNoteCount}</dd>
                <dt className="text-gray-500">AI summary</dt>
                <dd className="text-gray-900">
                  {aiTicketSummaryEnabled && allPosts.length >= aiTicketSummaryMinPosts ? 'Available' : 'Not available'}
                </dd>
              </dl>
            </div>
          )}

          {/* Keyboard shortcuts (agents only, #1) */}
          {isAgent && (
            <>
              <TicketShortcuts
                ticketId={ticket.id}
                title={ticket.title}
                slug={ticket.slug}
                shortcuts={agentShortcuts}
              />
              <details className="mt-4 text-xs text-gray-600" data-testid="shortcuts-help">
                <summary className="cursor-pointer text-gray-500 hover:text-gray-800">Keyboard shortcuts</summary>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  {SHORTCUT_ACTIONS.filter((a) => agentShortcuts[a.id]).map((a) => (
                    <div key={a.id} className="contents">
                      <dt><kbd className="rounded border border-gray-300 bg-gray-50 px-1 font-mono">{agentShortcuts[a.id]}</kbd></dt>
                      <dd title={a.description}>{a.label}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </>
          )}
        </TicketDetailsPanel>
      </div>

      {/* Realtime subscription for live updates */}
      <RealtimeTicketUpdates ticketId={ticket.id} />
    </div>
  );
}

'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { stopResolutionTimer } from '@/lib/utils/sla';

export type TicketLinkCandidate = {
  id: number;
  title: string;
  status: string;
  contact: string;
  isPrivate: boolean;
};

async function requireAgentRole() {
  const supabase = await createServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: profile } = await supabase
    .from('profiles')
    .select('id, role, is_blocked')
    .eq('id', user.id)
    .single();
  if (!profile || profile.is_blocked || !['agent', 'admin'].includes(profile.role)) {
    throw new Error('Forbidden');
  }
  return { supabase, user, profile };
}

export async function searchTicketLinkCandidates(currentTicketId: number, input: string): Promise<TicketLinkCandidate[]> {
  const { supabase } = await requireAgentRole();
  const search = input.trim().slice(0, 120);
  if (!search) return [];

  let query = supabase.from('agent_tickets')
    .select('id, title, status, creator_display_name, creator_email, is_private')
    .neq('id', currentTicketId)
    .is('merged_into_id', null)
    .is('duplicate_of_id', null);
  const number = /^#?\s*(\d+)$/.exec(search)?.[1];
  if (number) {
    const id = Number(number);
    if (!Number.isSafeInteger(id) || id < 1) return [];
    query = query.eq('id', id);
  } else {
    const pattern = JSON.stringify(`%${search}%`);
    query = query.or(`title.ilike.${pattern},creator_display_name.ilike.${pattern},creator_email.ilike.${pattern}`);
  }

  const { data, error } = await query.order('updated_at', { ascending: false }).limit(12);
  if (error) throw new Error('Could not search tickets.');

  return (data ?? []).map((ticket) => ({
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    contact: ticket.creator_display_name || ticket.creator_email,
    isPrivate: ticket.is_private,
  }));
}

export async function markAsDuplicate(formData: FormData): Promise<{ error?: string }> {
  const { supabase, user } = await requireAgentRole();
  const ticketId = Number(formData.get('ticket_id'));
  const originalTicketId = Number(formData.get('original_ticket_id'));
  const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
  if (!validId(ticketId) || !validId(originalTicketId) || ticketId === originalTicketId) {
    return { error: 'Choose a different ticket as the original.' };
  }

  const [{ data: ticket, error: ticketError }, { data: original, error: originalError }] = await Promise.all([
    supabase.from('tickets').select('id, slug, merged_into_id, duplicate_of_id').eq('id', ticketId).maybeSingle(),
    supabase.from('tickets').select('id, merged_into_id, duplicate_of_id').eq('id', originalTicketId).maybeSingle(),
  ]);
  if (ticketError || originalError) return { error: 'Could not verify the tickets. Try again.' };
  if (!ticket || ticket.merged_into_id) return { error: 'This ticket is no longer available for marking as a duplicate.' };
  if (ticket.duplicate_of_id === originalTicketId) return {};
  if (ticket.duplicate_of_id) return { error: 'This ticket is already linked to a different original.' };
  if (!original || original.merged_into_id || original.duplicate_of_id) {
    return { error: 'The selected original is no longer available. Choose another ticket.' };
  }

  const { data: updated, error } = await supabase
    .from('tickets')
    .update({ duplicate_of_id: originalTicketId, status: 'closed' })
    .eq('id', ticketId)
    .is('duplicate_of_id', null)
    .is('merged_into_id', null)
    .select('id')
    .maybeSingle();
  if (error || !updated) return { error: 'Could not close the ticket as a duplicate. Refresh and try again.' };

  // Fetch duplicate post template
  const { data: tpl } = await supabase
    .from('notification_templates')
    .select('body')
    .eq('event_type', 'duplicate_post')
    .single();

  const templateBody = tpl?.body ?? `This ticket has been closed as a duplicate of [#${originalTicketId}](/tickets/${originalTicketId}/redirect).`;
  const renderedBody = templateBody.replace(/\{\{ticketId\}\}/g, String(originalTicketId));

  // Insert system post on the source ticket
  await supabase.from('posts').insert({
    ticket_id: ticketId,
    author_id: user.id,
    body: renderedBody,
    post_type: 'post',
  });

  // Activity log
  await supabase.from('activity_log').insert({
    ticket_id: ticketId,
    actor_id: user.id,
    action: 'marked_duplicate',
    details: { original_ticket_id: originalTicketId },
  });

  // Freeze SLA — do NOT schedule CSAT, do NOT send notifications
  stopResolutionTimer(ticketId).catch((err) => console.error('[sla]', err));

  revalidatePath(`/tickets/${ticketId}/${ticket.slug}`);
  revalidatePath('/agent');
  revalidatePath('/tickets');
  revalidatePath('/tickets/public');
  return {};
}

export async function removeDuplicateLink(formData: FormData): Promise<void> {
  const { supabase, user } = await requireAgentRole();

  const ticketId = Number(formData.get('ticket_id'));
  if (!ticketId) return;

  const { data: ticket } = await supabase
    .from('tickets')
    .select('id, slug, duplicate_of_id')
    .eq('id', ticketId)
    .single();

  if (!ticket || !ticket.duplicate_of_id) return;

  const previousOriginalId = ticket.duplicate_of_id;

  // Clear duplicate link, do NOT change status
  const { error } = await supabase
    .from('tickets')
    .update({ duplicate_of_id: null })
    .eq('id', ticketId);

  if (error) return;

  // Activity log
  await supabase.from('activity_log').insert({
    ticket_id: ticketId,
    actor_id: user.id,
    action: 'duplicate_removed',
    details: { previous_original_id: previousOriginalId },
  });

  revalidatePath(`/tickets/${ticketId}/${ticket.slug}`);
  revalidatePath('/agent');
}

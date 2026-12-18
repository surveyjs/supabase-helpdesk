'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createServerClient, createServiceRoleClient } from '@/lib/supabase/server';
import { cancelCsatSurvey } from '@/lib/utils/csat';
import { stopResolutionTimer, recalculateSlaTargets } from '@/lib/utils/sla';

export type TicketLinkCandidate = {
  id: number;
  title: string;
  status: string;
  contact: string;
  isPrivate: boolean;
  ownerId: string;
};

async function requireAgentRole() {
  const supabase = await createServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_blocked')
    .eq('id', user.id)
    .single();
  if (!profile || profile.is_blocked || !['agent', 'admin'].includes(profile.role)) {
    throw new Error('Forbidden');
  }
  return { supabase, user };
}

export async function searchTicketLinkCandidates(currentTicketId: number, input: string): Promise<TicketLinkCandidate[]> {
  const { supabase } = await requireAgentRole();
  const search = input.trim().slice(0, 120);
  if (!search) return [];

  let query = supabase.from('agent_tickets')
    .select('id, title, status, creator_id, creator_display_name, creator_email, is_private')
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
    ownerId: ticket.creator_id,
  }));
}

export async function mergeTickets(formData: FormData): Promise<{ error?: string }> {
  const { user } = await requireAgentRole();
  const primaryId = Number(formData.get('primary_id'));
  const secondaryIds = formData.getAll('secondary_id').map(Number);
  const note = String(formData.get('note') ?? '').trim();
  const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
  if (!validId(primaryId) || secondaryIds.length < 1 || secondaryIds.length > 10
    || secondaryIds.some((id) => !validId(id) || id === primaryId)
    || new Set(secondaryIds).size !== secondaryIds.length || note.length > 4000) {
    return { error: 'Check the selected tickets and try again.' };
  }

  const svc = createServiceRoleClient();
  const { data, error } = await svc.rpc('merge_ticket_group', {
    primary_id: primaryId,
    secondary_ids: secondaryIds,
    actor_id: user.id,
    merge_note: note,
    public_note: formData.get('note_visibility') === 'public',
    include_recipients: formData.get('include_recipients') === 'on',
  });
  if (error) {
    if (error.code === '22023') return { error: error.message };
    console.error('Ticket merge failed', error);
    return { error: 'Could not merge these tickets. Try again.' };
  }

  const primary = data?.find((ticket: { id: number }) => ticket.id === primaryId);
  const followup = await Promise.allSettled([
    ...secondaryIds.flatMap((id) => [cancelCsatSurvey(id), stopResolutionTimer(id)]),
    ...(primary?.severity_changed ? [recalculateSlaTargets(primaryId, primary.severity)] : []),
  ]);
  for (const result of followup) {
    if (result.status === 'rejected') console.error('Ticket merge follow-up failed', result.reason);
  }
  for (const ticket of data ?? []) revalidatePath(`/tickets/${ticket.id}/${ticket.slug}`);
  revalidatePath('/agent');
  revalidatePath('/tickets');
  revalidatePath('/tickets/public');
  return {};
}

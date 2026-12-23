// Pure helpers for importing AnswerDesk Message-IDs (see ../email-refs.mjs).

/** Same rule as normalizeMessageId in src/lib/utils/email-parser.ts (trim, strip one <>, lower-case), but '' -> null. */
export function normalizeMessageId(id) {
  let s = String(id ?? '').trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  s = s.trim().toLowerCase();
  return s === '' ? null : s;
}

/** Escapes a value for PostgreSQL COPY text format (\copy reads the TSV that way). */
export function tsvEscape(v) {
  return v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/**
 * references: rows { MimeMessageId, Ticket_Id } (rows without a Ticket_Id are counted as
 * unmappedReferences and skipped); emailPosts: rows { Post_Id, MimeMessageId };
 * postTicket: Map<postId, ticketId>. The first occurrence of a Message-ID wins.
 * Returns { rows: [messageId, ticketLegacyId][], counts }.
 */
export function collectEmailRefs({ references, emailPosts, postTicket }) {
  const seen = new Map();
  const counts = { references: 0, unmappedReferences: 0, posts: 0, unmappedPosts: 0, duplicates: 0, empty: 0 };
  const add = (rawId, ticketId, kind) => {
    const id = normalizeMessageId(rawId);
    if (id === null) { counts.empty++; return; }
    if (seen.has(id)) { counts.duplicates++; return; }
    seen.set(id, ticketId);
    counts[kind]++;
  };
  for (const r of references) {
    // A NULL Ticket_Id would make the TSV row fail the UUID column and abort the load.
    const ticketId = String(r.Ticket_Id ?? '').trim();
    if (!ticketId) { counts.unmappedReferences++; continue; }
    add(r.MimeMessageId, ticketId, 'references');
  }
  for (const p of emailPosts) {
    const ticketId = postTicket.get(p.Post_Id);
    if (!ticketId) { counts.unmappedPosts++; continue; }
    add(p.MimeMessageId, ticketId, 'posts');
  }
  return { rows: [...seen], counts };
}

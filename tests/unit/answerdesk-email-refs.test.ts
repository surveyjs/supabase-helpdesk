import { describe, it, expect } from 'vitest';
import { normalizeMessageId, collectEmailRefs, tsvEscape } from '../../scripts/answerdesk/lib/email-refs.mjs';
import { normalizeMessageId as appNormalize } from '../../src/lib/utils/email-parser';

const T1 = '00000000-0000-4000-8000-000000000001';
const T2 = '00000000-0000-4000-8000-000000000002';

describe('normalizeMessageId', () => {
  it('matches the app rule and returns null for empty input', () => {
    expect(normalizeMessageId(' <AbC@x> ')).toBe('abc@x');
    expect(normalizeMessageId('')).toBeNull();
    expect(normalizeMessageId('  <>  ')).toBeNull();
  });

  it('app and script normalize the same way', () => {
    for (const s of [' <AbC@x> ', 'plain@host', '<A@B.C>', '<unclosed@x', ' < spaced@x > ']) {
      expect(normalizeMessageId(s)).toBe(appNormalize(s));
    }
    // The app returns '' where the script returns null (callers skip empties either way).
    expect(appNormalize('')).toBe('');
  });
});

describe('collectEmailRefs', () => {
  const none: never[] = [];

  it('maps EmailReferences rows directly', () => {
    const r = collectEmailRefs({
      references: [{ MimeMessageId: '<A@x>', Ticket_Id: T1 }],
      emailPosts: none,
      postTicket: new Map(),
    });
    expect(r.rows).toEqual([['a@x', T1]]);
    expect(r.counts.references).toBe(1);
  });

  it("maps EmailPosts through the post's ticket and counts unmapped posts", () => {
    const r = collectEmailRefs({
      references: none,
      emailPosts: [
        { Post_Id: 'p1', MimeMessageId: '<b@x>' },
        { Post_Id: 'p2', MimeMessageId: '<c@x>' },
      ],
      postTicket: new Map([['p1', T2]]),
    });
    expect(r.rows).toEqual([['b@x', T2]]);
    expect(r.counts.posts).toBe(1);
    expect(r.counts.unmappedPosts).toBe(1);
  });

  it('keeps the first ticket for a duplicate Message-ID and counts duplicates', () => {
    const r = collectEmailRefs({
      references: [
        { MimeMessageId: '<d@x>', Ticket_Id: T1 },
        { MimeMessageId: '<D@X>', Ticket_Id: T2 },
      ],
      emailPosts: [{ Post_Id: 'p1', MimeMessageId: 'd@x' }],
      postTicket: new Map([['p1', T2]]),
    });
    expect(r.rows).toEqual([['d@x', T1]]);
    expect(r.counts.duplicates).toBe(2);
  });

  it('skips and counts EmailReferences rows without a ticket (I6)', () => {
    const r = collectEmailRefs({
      references: [
        { MimeMessageId: '<n1@x>', Ticket_Id: null },
        { MimeMessageId: '<n2@x>', Ticket_Id: '' },
        { MimeMessageId: '<n3@x>', Ticket_Id: '  ' },
        { MimeMessageId: '<n4@x>' },
        { MimeMessageId: '<ok@x>', Ticket_Id: T1 },
      ],
      emailPosts: none,
      postTicket: new Map(),
    });
    expect(r.rows).toEqual([['ok@x', T1]]);
    expect(r.counts.references).toBe(1);
    expect(r.counts.unmappedReferences).toBe(4);
    // A row skipped for its missing ticket does not claim the Message-ID.
    const later = collectEmailRefs({
      references: [{ MimeMessageId: '<same@x>', Ticket_Id: null }],
      emailPosts: [{ Post_Id: 'p1', MimeMessageId: '<same@x>' }],
      postTicket: new Map([['p1', T2]]),
    });
    expect(later.rows).toEqual([['same@x', T2]]);
  });

  it('skips empty Message-IDs', () => {
    const r = collectEmailRefs({
      references: [{ MimeMessageId: '', Ticket_Id: T1 }],
      emailPosts: [{ Post_Id: 'p1', MimeMessageId: ' <> ' }],
      postTicket: new Map([['p1', T1]]),
    });
    expect(r.rows).toEqual([]);
    expect(r.counts.empty).toBe(2);
  });
});

describe('tsvEscape', () => {
  it('escapes characters that COPY text format would interpret', () => {
    expect(tsvEscape('a\\b\tc\nd\re')).toBe('a\\\\b\\tc\\nd\\re');
  });
});

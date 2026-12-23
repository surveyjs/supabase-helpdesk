#!/usr/bin/env node
// List the AnswerDesk email Message-IDs with their ticket, so email-refs.sql can
// load them into ticket_email_references (inbound threading of replies to old mail).
//
//   node scripts/answerdesk/email-refs.mjs --pkg <export package> --out <dir>
//
// Writes <dir>/email_refs.tsv (normalised Message-ID, source ticket id) and
// prints counts only.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadSchema, readTable } from './lib/source.mjs';
import { collectEmailRefs, tsvEscape } from './lib/email-refs.mjs';

const { values: args } = parseArgs({
  options: { pkg: { type: 'string' }, out: { type: 'string' } },
});
if (!args.pkg || !args.out) {
  console.error('Usage: email-refs.mjs --pkg <export package dir> --out <dir>');
  process.exit(2);
}

const schema = loadSchema(args.pkg);
const postTicket = new Map();
for (const p of readTable(args.pkg, schema, 'Posts')) {
  if (p.Ticket_Id) postTicket.set(p.Id, p.Ticket_Id);
}
const { rows, counts } = collectEmailRefs({
  references: readTable(args.pkg, schema, 'EmailReferences'),
  emailPosts: readTable(args.pkg, schema, 'EmailPosts'),
  postTicket,
});

fs.mkdirSync(args.out, { recursive: true });
const file = path.join(args.out, 'email_refs.tsv');
fs.writeFileSync(file, rows.map(([id, t]) => `${tsvEscape(id)}\t${t}\n`).join(''));
console.log(
  `${rows.length} Message-IDs written to ${file} ` +
    `(from EmailReferences: ${counts.references}, from EmailPosts: ${counts.posts}; ` +
    `skipped: ${counts.unmappedReferences} references without a ticket, ${counts.unmappedPosts} posts without a ticket, ` +
    `${counts.duplicates} duplicates, ${counts.empty} empty)`,
);

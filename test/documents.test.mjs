import test from 'node:test';
import assert from 'node:assert/strict';
import { readDocument } from '../src/documents.mjs';
import { makeDocx, makeOdt, makePdf, makePptx, makeXlsx } from './doc-fixtures.cjs';

test('a PDF gives its text, page by page', async () => {
  const got = await readDocument('report.pdf', makePdf([['Quarterly report', 'Sales went up.'], ['Second page']]));
  assert.equal(got.pages, 2);
  assert.equal(got.text, 'Page 1\nQuarterly report\nSales went up.\n\nPage 2\nSecond page');
});

test('Word, Excel, PowerPoint and OpenDocument files give their text', async () => {
  for (const [name, bytes, want] of [
    ['plan.docx', makeDocx(['Plan & goals', ['Step', 'Owner'], 'Done.']), 'Plan & goals\nStep\tOwner\nDone.'],
    ['fruit.xlsx', makeXlsx([['Name', 'Count'], ['apples', 3]], 'Fruit'), 'Sheet: Fruit\nName\tCount\napples\t3'],
    ['deck.pptx', makePptx([['Title slide'], ['Point one', 'Point two']]), 'Slide 1\nTitle slide\n\nSlide 2\nPoint one\nPoint two'],
    ['notes.odt', makeOdt(['First', 'Second']), 'First\nSecond'],
  ]) assert.equal((await readDocument(name, bytes)).text, want, name);
});

test('a document that cannot be read says why', async () => {
  await assert.rejects(readDocument('scan.pdf', makePdf([[]])), /scan\.pdf has no text to read: its pages look like pictures \(a scan\)/);
  await assert.rejects(readDocument('broken.pdf', Buffer.from('not a pdf')), /broken\.pdf could not be read/);
  await assert.rejects(readDocument('broken.docx', Buffer.from('not a zip')), /broken\.docx could not be read/);
  await assert.rejects(readDocument('old.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0])), /older Word file \(\.doc\).*save it as \.docx/);
});

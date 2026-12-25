// The engine takes picture positions from the operator list pdf.js drew from, and reads a page again only when that list may differ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawnListMatches } from '../public/js/pdf-layout-engine.js';

const OPS = { save: 10, restore: 11, transform: 12, beginAnnotation: 80, paintImageMaskXObjectGroup: 84, paintImageXObject: 85, paintInlineImageXObjectGroup: 87, paintImageXObjectRepeat: 88, paintImageMaskXObjectRepeat: 89 };
const list = (...fnArray) => ({ fnArray, argsArray: fnArray.map(() => []), lastChunk: true });
const link = { subtype: 'Link', hasAppearance: false };

test('the list drawn from is reused for a plain page, with or without pictures and links', () => {
  assert.equal(drawnListMatches(list(OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore), [], OPS), true);
  assert.equal(drawnListMatches(list(OPS.save, OPS.restore), [link, link], OPS), true);
});

test('the page is read again when the list drawn from may differ from what is on screen', () => {
  for (const op of [OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintImageMaskXObjectGroup, OPS.paintInlineImageXObjectGroup, OPS.beginAnnotation]) {
    assert.equal(drawnListMatches(list(OPS.save, op, OPS.restore), [], OPS), false, `operator ${op}`);
  }
  assert.equal(drawnListMatches(list(OPS.save), [link, { subtype: 'Stamp', hasAppearance: true }], OPS), false);
  assert.equal(drawnListMatches(list(OPS.save), [{ subtype: 'Link', hasAppearance: true }], OPS), false);
  assert.equal(drawnListMatches(null, [], OPS), false);
  assert.equal(drawnListMatches({ fnArray: [], lastChunk: false }, [], OPS), false);
  assert.equal(drawnListMatches(list(OPS.save), null, OPS), false);
});

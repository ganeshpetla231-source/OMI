import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkPages, cosineSimilarity, retrieveTopChunks } from '../server/rag.js';

test('chunks retain page numbers and use the configured overlap', () => {
  const words = Array.from({ length: 600 }, (_, index) => `w${index}`);
  const chunks = chunkPages([
    { page: 1, text: words.slice(0, 300).join(' ') },
    { page: 2, text: words.slice(300).join(' ') }
  ]);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].text.split(' ').length, 500);
  assert.equal(chunks[1].text.split(' ').length, 180);
  assert.deepEqual(chunks[0].pages, [1, 2]);
  assert.deepEqual(chunks[1].pages, [2]);
  assert.equal(chunks[0].text.split(' ').slice(-80).join(' '), chunks[1].text.split(' ').slice(0, 80).join(' '));
});

test('cosine similarity handles matching, orthogonal, and zero vectors', () => {
  assert.ok(Math.abs(cosineSimilarity([1, 2], [1, 2]) - 1) < 1e-12);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
});

test('retrieval ranks chunks by cosine similarity and limits results', () => {
  const documents = [{
    id: 'doc-1',
    name: 'resume.pdf',
    chunks: [
      { id: 'weak', text: 'low', pages: [1], embedding: [0, 1] },
      { id: 'strong', text: 'high', pages: [2], embedding: [1, 0] }
    ]
  }];
  assert.equal(retrieveTopChunks(documents, [1, 0], 1)[0].id, 'strong');
});

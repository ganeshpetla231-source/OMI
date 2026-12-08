export function chunkPages(pages, { maxWords = 500, overlapWords = 80 } = {}) {
  if (!Array.isArray(pages) || maxWords <= 0 || overlapWords < 0 || overlapWords >= maxWords) {
    throw new TypeError('Invalid pages or chunk sizing.');
  }

  const words = [];
  for (const page of pages) {
    const pageNumber = Number(page.page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || typeof page.text !== 'string') {
      throw new TypeError('Every page needs a positive page number and text.');
    }
    for (const word of page.text.trim().split(/\s+/u).filter(Boolean)) {
      words.push({ word, page: pageNumber });
    }
  }

  const chunks = [];
  const step = maxWords - overlapWords;
  for (let start = 0; start < words.length; start += step) {
    const slice = words.slice(start, start + maxWords);
    chunks.push({
      text: slice.map((item) => item.word).join(' '),
      pages: [...new Set(slice.map((item) => item.page))]
    });
  }
  return chunks;
}

export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) {
    return 0;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  if (!leftNorm || !rightNorm) return 0;
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))));
}

export function retrieveTopChunks(documents, queryEmbedding, limit = 5) {
  return documents
    .flatMap((document) => document.chunks.map((chunk) => ({
      ...chunk,
      documentId: document.id,
      documentName: document.name,
      similarity: cosineSimilarity(queryEmbedding, chunk.embedding)
    })))
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, limit);
}

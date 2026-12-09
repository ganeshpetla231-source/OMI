import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteAllLocalDocuments, uploadLocalDocument } from './localDocumentsApi';

describe('local PDF API', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('deletes documents through the local coach service', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ deleted: 2 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(deleteAllLocalDocuments()).resolves.toEqual({ deleted: 2 });
    expect(fetchMock).toHaveBeenCalledWith('/coach-api/documents', expect.objectContaining({
      method: 'DELETE',
      credentials: 'include',
    }));
  });

  it('surfaces local service errors instead of claiming data was deleted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'Local PDF storage is unavailable.' } }),
    }));

    await expect(deleteAllLocalDocuments()).rejects.toThrow('Local PDF storage is unavailable.');
  });

  it('uploads a PDF to local document storage', async () => {
    const file = new File(['%PDF-1.4 local'], 'guide.pdf', { type: 'application/pdf' });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'pdf-1', name: 'guide.pdf', ready: false }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(uploadLocalDocument(file)).resolves.toMatchObject({ id: 'pdf-1', name: 'guide.pdf' });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/coach-api/documents/upload');
    expect(options.method).toBe('POST');
    expect(options.body.get('pdf')).toMatchObject({
      name: file.name,
      type: file.type,
    });
  });

  it('reports local PDF upload failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'Local PDF storage is unavailable.' } }),
    }));

    await expect(uploadLocalDocument(new File(['pdf'], 'guide.pdf'))).rejects.toThrow('Local PDF storage is unavailable.');
  });
});
